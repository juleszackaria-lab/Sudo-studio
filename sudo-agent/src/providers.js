// Sudo Agent providers (P24). OpenAI-compatible chat completions over stdlib
// http/https. This module is the ONLY place that dials out, and only to the
// configured provider baseUrl. No other network. ASCII only.
'use strict';

const http = require('http');
const https = require('https');
const { maskSecrets } = require('./journal');

function joinUrl(base, p) {
  const b = String(base || '').replace(/\/+$/, '');
  return b + (p.startsWith('/') ? p : '/' + p);
}

function pickLib(url) {
  return url.protocol === 'https:' ? https : http;
}

// Provider config: { type: 'local'|'cloud', baseUrl, model, apiKey? }.
// Returns { ok, config } or { ok:false, error }. Never throws on bad input.
function normalizeConfig(raw) {
  if (!raw || typeof raw !== 'object') return { ok: false, error: 'provider non configure' };
  const type = raw.type === 'cloud' ? 'cloud' : raw.type === 'local' ? 'local' : null;
  if (!type) return { ok: false, error: 'provider invalide (type local|cloud requis)' };
  let u = null;
  try {
    u = new URL(String(raw.baseUrl || ''));
    if (u.protocol !== 'http:' && u.protocol !== 'https:') u = null;
  } catch (_) { u = null; }
  if (!u) return { ok: false, error: 'provider invalide (baseUrl http(s) requise)' };
  const model = typeof raw.model === 'string' ? raw.model.trim() : '';
  const apiKey = typeof raw.apiKey === 'string' && raw.apiKey ? raw.apiKey : null;
  if (type === 'cloud' && !apiKey) return { ok: false, error: 'Cle API manquante pour le fournisseur cloud (configurez-la dans les parametres).' };
  // P26-b: optional profile override (small|full|auto). Invalid values fall
  // back to auto-detection from the model id.
  const pv = typeof raw.profile === 'string' ? raw.profile.trim().toLowerCase() : '';
  const profile = (pv === 'small' || pv === 'full' || pv === 'auto') ? pv : 'auto';
  return { ok: true, config: { type, baseUrl: u.toString().replace(/\/+$/, ''), model, apiKey, profile } };
}

function headersFor(cfg) {
  const h = { 'Content-Type': 'application/json' };
  if (cfg.type === 'cloud' && cfg.apiKey) h.Authorization = 'Bearer ' + cfg.apiKey;
  return h;
}

// P49-4: optional sampling overrides, validated then merged into the
// /v1/chat/completions payload. opts: { temperature, topP, topK,
// repeatPenalty, maxTokens, stop }. Anything invalid is OMITTED (the
// runtime defaults apply: temp 0.1, top_p 0.9, repeat 1.1, max 512).
function samplingPayload(opts) {
  const out = {};
  // Flat ({ temperature, topP, ... }) or nested ({ sampling: {...} }).
  const o = (opts && typeof opts === 'object' && opts.sampling && typeof opts.sampling === 'object') ? opts.sampling : (opts || {});
  const num = (v) => (typeof v === 'number' && isFinite(v) ? v : null);
  const t = num(o.temperature);
  if (t !== null && t >= 0 && t <= 2) out.temperature = t;
  const tp = num(o.topP);
  if (tp !== null && tp > 0 && tp <= 1) out.top_p = tp;
  const tk = num(o.topK);
  if (tk !== null && tk >= 1 && tk <= 500) out.top_k = Math.floor(tk);
  const rp = num(o.repeatPenalty);
  if (rp !== null && rp >= 1 && rp <= 2) out.repeat_penalty = rp;
  const mt = num(o.maxTokens);
  if (mt !== null && mt >= 1 && mt <= 8192) out.max_tokens = Math.floor(mt);
  if (typeof o.stop === 'string' && o.stop) out.stop = [o.stop];
  else if (Array.isArray(o.stop) && o.stop.length) {
    out.stop = o.stop.filter((s) => typeof s === 'string' && s).slice(0, 8);
    if (!out.stop.length) delete out.stop;
  }
  return out;
}

function shortError(err) {
  const code = err && err.code ? String(err.code) : '';
  if (code === 'ECONNREFUSED' || code === 'EHOSTUNREACH' || code === 'ENETUNREACH') return 'connexion refusee';
  if (code === 'ETIMEDOUT' || code === 'ESOCKETTIMEDOUT' || code === 'UND_ERR_CONNECT_TIMEOUT') return 'delai depasse';
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') return 'hote inconnu';
  if (code === 'ECONNRESET' || code === 'EPIPE') return 'connexion interrompue';
  if (err && err.abortedByAgent) return 'annule';
  return maskSecrets(String((err && err.message) || err || 'erreur inconnue')).slice(0, 160);
}

// Probe: GET /v1/models with a short timeout. Fails fast (<5s) with a CLEAR
// error when the runtime is offline or no model is loaded. Never fake success.
function runtimeHealth(cfg, opts) {
  opts = opts || {};
  const timeoutMs = opts.timeoutMs || 2500;
  return new Promise((resolve) => {
    let done = false;
    const finish = (r) => { if (!done) { done = true; resolve(r); } };
    let url = null;
    try { url = new URL(joinUrl(cfg.baseUrl, '/health')); } catch (_) { finish({ ok: false, state: null }); return; }
    const lib = pickLib(url);
    let req = null;
    try {
      req = lib.request(url, { method: 'GET', headers: headersFor(cfg), timeout: timeoutMs }, (res) => {
        let body = '';
        res.on('data', (c) => { body += c; if (body.length > 262144) { try { res.destroy(); } catch (_) {} } });
        res.on('end', () => {
          if (res.statusCode < 200 || res.statusCode >= 300) { finish({ ok: false, state: null, httpStatus: res.statusCode }); return; }
          let d = null;
          try { d = JSON.parse(body); } catch (_) { d = null; }
          if (!d || typeof d !== 'object') { finish({ ok: false, state: null }); return; }
          const m = d.model && typeof d.model === 'object' ? d.model : {};
          const sys = d.system && typeof d.system === 'object' ? d.system : {};
          let state = m.state;
          if (state !== 'ready' && state !== 'loading' && state !== 'absent') {
            state = m.loaded ? 'ready' : (m.loading ? 'loading' : 'absent');
          }
          finish({
            ok: true,
            state: state,
            loaded: !!m.loaded,
            loading: !!m.loading,
            loadingSeconds: Number(m.loading_seconds) || 0,
            loadMs: m.load_ms === undefined ? null : m.load_ms,
            modelName: typeof m.name === 'string' ? m.name : null,
            modelError: typeof m.error === 'string' ? m.error : null,
            ramAvailableGb: typeof sys.ram_available_gb === 'number' ? sys.ram_available_gb : null,
            ramTotalGb: typeof sys.ram_total_gb === 'number' ? sys.ram_total_gb : null,
            ramSufficient: typeof sys.ram_sufficient === 'boolean' ? sys.ram_sufficient : null,
          });
        });
      });
    } catch (e) { finish({ ok: false, state: null }); return; }
    req.on('timeout', () => { try { req.destroy(new Error('timeout')); } catch (_) {} });
    req.on('error', () => finish({ ok: false, state: null }));
    req.end();
  });
}

// R23-1 : phrase francaise de l'etat du modele, avec la duree et la RAM.
function modelStateMessage(h) {
  if (!h || !h.ok) return null;
  if (h.state === 'loading') {
    return 'Chargement du modele... (' + (h.loadingSeconds || 0) + ' s)';
  }
  if (h.state === 'absent') {
    const ram = h.ramAvailableGb === null ? 'RAM libre inconnue' : (String(h.ramAvailableGb) + ' Go de RAM libres');
    if (h.ramSufficient === true) return 'Aucun modele charge (' + ram + ', suficiente : le chargement peut etre lance).';
    if (h.ramSufficient === false) return 'Aucun modele charge, et la RAM libre ne suffit pas (' + ram + ').';
    return 'Aucun modele charge (' + ram + ').';
  }
  return null;
}

// R23-1 : demander au runtime de charger le modele (POST /reload).
// Le reseau vit ICI : loop.js n a pas le droit de faire d E/S reseau
// (regle d architecture verifiee par test-e4-11.js R3d).
async function lancerChargementModele(provider) {
  try {
    const http = require('http');
    const https = require('https');
    const u = new URL(require('./providers').joinUrl(provider.baseUrl, '/reload'));
    const lib = u.protocol === 'https:' ? https : http;
    return await new Promise((resolve) => {
      const charge = Buffer.from('{}', 'utf8');
      const req = lib.request(u, { method: 'POST', timeout: 8000,
        headers: { 'Content-Type': 'application/json', 'Content-Length': charge.length } }, (res) => {
        let b = '';
        res.on('data', (c) => { b += c; if (b.length > 8192) { try { res.destroy(); } catch (_) {} } });
        res.on('end', () => {
          let j = null; try { j = JSON.parse(b); } catch (_) { j = null; }
          resolve({ ok: res.statusCode >= 200 && res.statusCode < 300, status: res.statusCode, body: j });
        });
      });
      req.on('error', (e) => resolve({ ok: false, error: String((e && e.message) || e).slice(0, 160) }));
      req.on('timeout', () => { try { req.destroy(); } catch (_) {} resolve({ ok: false, error: 'delai depasse' }); });
      req.write(charge);
      req.end();
    });
  } catch (e) { return { ok: false, error: String((e && e.message) || e).slice(0, 160) }; }
}

function probeProvider(cfg, opts) {
  opts = opts || {};
  const timeoutMs = opts.timeoutMs || 4000;
  return new Promise((resolve) => {
    let done = false;
    const finish = (r) => { if (!done) { done = true; resolve(r); } };
    let url = null;
    try { url = new URL(joinUrl(cfg.baseUrl, '/v1/models')); } catch (_) { finish({ ok: false, code: 'bad_config', error: 'provider invalide (baseUrl).' }); return; }
    const lib = pickLib(url);
    let req = null;
    try {
      req = lib.request(url, { method: 'GET', headers: headersFor(cfg), timeout: timeoutMs }, (res) => {
        let body = '';
        res.on('data', (c) => { body += c; if (body.length > 65536) { try { res.destroy(); } catch (_) {} } });
        res.on('end', () => {
          if (res.statusCode < 200 || res.statusCode >= 300) {
            const provider = cfg.type === 'local' ? 'runtime local' : 'fournisseur cloud';
            finish({ ok: false, code: 'provider_error', error: 'Erreur du ' + provider + ' (HTTP ' + res.statusCode + ').' });
            return;
          }
          let data = null;
          try { data = JSON.parse(body); } catch (_) { data = null; }
          const items = data && Array.isArray(data.data) ? data.data : [];
          const models = items.map((m) => m && m.id).filter((x) => typeof x === 'string');
          // P26-b: keep per-model details (runtime n_ctx) for context budget.
          const details = items.filter((m) => m && typeof m.id === 'string').map((m) => ({ id: m.id, n_ctx: m.n_ctx }));
          if (!models.length) {
            // R23-1 : liste vide ne veut pas dire panne. On demande au runtime ou
            // en est le modele : en chargement (on attend) ou absent (on dit la RAM).
            if (cfg.type === 'local') {
              runtimeHealth(cfg, { timeoutMs: Math.min(timeoutMs, 2500) }).then((h) => {
                const msg = modelStateMessage(h);
                if (h && h.ok && h.state === 'loading') {
                  finish({ ok: false, code: 'model_loading', models: [], details: [], health: h,
                    loadingSeconds: h.loadingSeconds, error: msg });
                  return;
                }
                finish({ ok: false, code: 'no_model', models: [], details: [], health: h,
                  ramAvailableGb: h && h.ramAvailableGb, ramSufficient: h && h.ramSufficient,
                  error: msg || 'Aucun modele charge sur le runtime local (liste des modeles vide).' });
              }).catch(() => {
                finish({ ok: false, code: 'no_model', models: [], details: [], error: 'Aucun modele charge sur le runtime local (liste des modeles vide).' });
              });
              return;
            }
            finish({ ok: false, code: 'no_model', models: [], details: [], error: 'Aucun modele charge sur le runtime local (liste des modeles vide).' });
            return;
          }
          finish({ ok: true, models, details });
        });
      });
    } catch (e) { finish({ ok: false, code: 'provider_error', error: 'Erreur du fournisseur: ' + shortError(e) }); return; }
    req.on('timeout', () => { try { req.destroy(new Error('timeout')); } catch (_) {} });
    req.on('error', (e) => {
      if (cfg.type === 'local') {
        finish({ ok: false, code: 'runtime_offline', error: 'Runtime local hors ligne: ' + cfg.baseUrl + ' injoignable (' + shortError(e) + '). Demarrez le runtime ou verifiez le provider actif.' });
      } else {
        finish({ ok: false, code: 'provider_unreachable', error: 'Fournisseur cloud injoignable (' + shortError(e) + ').' });
      }
    });
    req.end();
  });
}

// Streaming chat: POST /v1/chat/completions { stream:true }, SSE parse.
// opts: { model, timeoutMs, onToken, shouldAbort, onRequest }.
// Resolves { text, usage } or rejects { code, message }.
function streamChat(cfg, messages, opts) {
  opts = opts || {};
  const model = opts.model;
  const timeoutMs = opts.timeoutMs || 120000;
  return new Promise((resolve, reject) => {
    let done = false;
    let text = ''; // accumulated reply (outer scope: abort handlers need it too)
    const fail = (code, message) => { if (!done) { done = true; const e = new Error(message); e.code = code; reject(e); } };
    const win = (r) => { if (!done) { done = true; resolve(r); } };
    let url = null;
    try { url = new URL(joinUrl(cfg.baseUrl, '/v1/chat/completions')); } catch (_) { fail('bad_config', 'provider invalide (baseUrl).'); return; }
    const payload = JSON.stringify(Object.assign({ model, messages, stream: true }, samplingPayload(opts)));
    const lib = pickLib(url);
    let req = null;
    try {
      req = lib.request(url, { method: 'POST', headers: Object.assign({ 'Content-Length': Buffer.byteLength(payload) }, headersFor(cfg)), timeout: timeoutMs }, (res) => {
        if (res.statusCode < 200 || res.statusCode >= 300) {
          let body = '';
          res.on('data', (c) => { body += c; if (body.length > 8192) { try { res.destroy(); } catch (_) {} } });
          res.on('end', () => fail('provider_error', 'Erreur du fournisseur (HTTP ' + res.statusCode + '): ' + maskSecrets(body).slice(0, 200)));
          return;
        }
        let buf = '';
        text = '';
        let usage = null;
        const pump = () => {
          if (opts.shouldAbort && opts.shouldAbort()) {
            try { req.destroy(Object.assign(new Error('aborted'), { abortedByAgent: true })); } catch (_) {}
            return;
          }
        };
        res.on('data', (chunk) => {
          pump();
          buf += chunk.toString('utf8');
          let idx;
          while ((idx = buf.indexOf('\n')) !== -1) {
            const line = buf.slice(0, idx).trim();
            buf = buf.slice(idx + 1);
            if (!line.startsWith('data:')) continue;
            const data = line.slice(5).trim();
            if (data === '[DONE]') { win({ text, usage }); try { res.destroy(); } catch (_) {} return; }
            let ev = null;
            try { ev = JSON.parse(data); } catch (_) { continue; }
            if (ev.usage && typeof ev.usage === 'object') usage = ev.usage;
            const delta = ev.choices && ev.choices[0] && ev.choices[0].delta ? ev.choices[0].delta.content : null;
            if (typeof delta === 'string' && delta) {
              text += delta;
              try { if (opts.onToken) opts.onToken(delta, text); } catch (_) {}
            }
          }
        });
        res.on('end', () => win({ text, usage }));
        res.on('error', (e) => {
          if (e && e.abortedByAgent) { const a = new Error('aborted'); a.code = 'aborted'; a.partial = text; if (!done) { done = true; reject(a); } }
          // P48(4): the runtime dying MID-stream drops the socket (reset/
          // broken pipe). On a local provider that is runtime_offline, not
          // a provider error, so the turn waits for the supervised restart.
          else if (cfg.type === 'local' && e && (e.code === 'ECONNRESET' || e.code === 'EPIPE' || e.code === 'ECONNREFUSED')) {
            const a = new Error('Runtime local hors ligne: ' + cfg.baseUrl + ' injoignable (' + shortError(e) + ').');
            a.code = 'runtime_offline'; a.partial = text; if (!done) { done = true; reject(a); }
          }
          else fail('provider_error', 'Erreur du fournisseur: ' + shortError(e));
        });
      });
    } catch (e) { fail('provider_error', 'Erreur du fournisseur: ' + shortError(e)); return; }
    req.on('timeout', () => { try { req.destroy(new Error('timeout')); } catch (_) {} });
    req.on('error', (e) => {
      if (e && e.abortedByAgent) { const a = new Error('aborted'); a.code = 'aborted'; a.partial = text; if (!done) { done = true; reject(a); } }
      else if (cfg.type === 'local') fail('runtime_offline', 'Runtime local hors ligne: ' + cfg.baseUrl + ' injoignable (' + shortError(e) + ').');
      else fail('provider_unreachable', 'Fournisseur cloud injoignable (' + shortError(e) + ').');
    });
    if (opts.onRequest) { try { opts.onRequest(req); } catch (_) {} }
    req.write(payload);
    req.end();
  });
}

module.exports = {
  lancerChargementModele,
  // R23-1 : etat du modele (pret / en chargement / absent), duree et RAM.
  runtimeHealth, modelStateMessage,
  monoMs,
  runtimeDeadline, normalizeConfig, probeProvider, streamChat, chatOnce, joinUrl, waitForRuntime,
  samplingPayload, countTokens, probeHeartbeat };

// P68-B: comptage REEL des jetons par le runtime local (POST /tokenize).
// Resout { tokens, source:'comptage runtime' } ou { tokens:null } : jamais
// d'exception (l'appelant retombe sur son estimation). Timeout court : un
// comptage qui traine ne doit pas retarder un tour.
function countTokens(cfg, text, opts) {
  opts = opts || {};
  return new Promise((resolve) => {
    let url = null;
    try { url = new URL(joinUrl(cfg && cfg.baseUrl, '/tokenize')); } catch (_) {
      resolve({ tokens: null, source: 'indisponible' });
      return;
    }
    const body = JSON.stringify({ text: String(text === undefined ? '' : text) });
    const lib = pickLib(url);
    let req = null;
    const finish = (res) => { try { resolve(res); } catch (_) {} };
    try {
      req = lib.request({ hostname: url.hostname, port: url.port || 80, path: url.pathname,
        method: 'POST', timeout: opts.timeoutMs || 4000,
        headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) } },
      (res) => {
        let raw = '';
        res.setEncoding('utf8');
        res.on('data', (c) => { raw += c; });
        res.on('end', () => {
          try {
            const data = JSON.parse(raw);
            if (res.statusCode >= 200 && res.statusCode < 300 && Number.isFinite(data.tokens)) {
              finish({ tokens: Number(data.tokens), source: 'comptage runtime' });
            } else {
              finish({ tokens: null, source: 'refus runtime (' + res.statusCode + ')' });
            }
          } catch (_) { finish({ tokens: null, source: 'reponse illisible' }); }
        });
      });
      req.on('timeout', () => { try { req.destroy(); } catch (_) {} finish({ tokens: null, source: 'delai' }); });
      req.on('error', () => finish({ tokens: null, source: 'runtime injoignable' }));
      req.write(body);
      req.end();
    } catch (_) { finish({ tokens: null, source: 'erreur transport' }); }
  });
}

// Non-streaming chat, optional tools (P25). opts: { model, messages, tools?,
// toolChoice?, temperature?, topP?, topK?, repeatPenalty?, maxTokens?,
// stop?, timeoutMs, onRequest }. Resolves { text, toolCalls, usage } where
// toolCalls is [{ id, name, argsText, args, parseError }]. Rejects
// { code, message }.
function chatOnce(cfg, opts) {
  opts = opts || {};
  const model = opts.model;
  const timeoutMs = opts.timeoutMs || 120000;
  return new Promise((resolve, reject) => {
    let done = false;
    const fail = (code, message, status) => { if (!done) { done = true; const e = new Error(message); e.code = code; if (status) e.status = status; reject(e); } };
    let url = null;
    try { url = new URL(joinUrl(cfg.baseUrl, '/v1/chat/completions')); } catch (_) { fail('bad_config', 'provider invalide (baseUrl).'); return; }
    // P49-1: tool_choice 'required' forces a tool call on providers that
    // honor it (cloud); the local runtime already grammar-forces JSON.
    const onceBody = Object.assign({ model, messages: opts.messages || [], stream: false,
      tools: opts.tools || undefined }, samplingPayload(opts));
    if (opts.toolChoice === 'required' || opts.toolChoice === 'auto' || opts.toolChoice === 'none') {
      onceBody.tool_choice = opts.toolChoice;
    }
    const payload = JSON.stringify(onceBody);
    const lib = pickLib(url);
    let req = null;
    try {
      req = lib.request(url, { method: 'POST', headers: Object.assign({ 'Content-Length': Buffer.byteLength(payload) }, headersFor(cfg)), timeout: timeoutMs }, (res) => {
        let body = '';
        res.on('data', (c) => { body += c; if (body.length > 4 * 1024 * 1024) { try { res.destroy(); } catch (_) {} } });
        res.on('end', () => {
          if (res.statusCode < 200 || res.statusCode >= 300) {
            fail('provider_error', 'Erreur du fournisseur (HTTP ' + res.statusCode + '): ' + maskSecrets(body).slice(0, 200), res.statusCode);
            return;
          }
          let data = null;
          try { data = JSON.parse(body); } catch (_) { fail('provider_error', 'Reponse fournisseur illisible.'); return; }
          const msg = data && data.choices && data.choices[0] && data.choices[0].message;
          if (!msg) { fail('provider_error', 'Reponse fournisseur vide.'); return; }
          // P55-2: le runtime repond 200 + erreur structuree quand l'appel
          // d'outil reste inutilisable apres reparation. Ce n'est PAS une panne
          // du fournisseur : le moteur doit pouvoir reprendre (essais reduits,
          // puis format de secours).
          const invalidCall = (data && data.error && data.error.code === 'invalid_tool_call')
            ? { code: 'invalid_tool_call', field: data.error.field || 'json',
              message: String(data.error.message || '').slice(0, 600),
              example: data.error.example || {}, detail: String(data.error.detail || '').slice(0, 300) }
            : null;
          const rawCalls = Array.isArray(msg.tool_calls) ? msg.tool_calls : [];
          const toolCalls = rawCalls.map((c, i) => {
            const fn = (c && c.function) || {};
            const argsText = typeof fn.arguments === 'string' ? fn.arguments : JSON.stringify(fn.arguments === undefined ? {} : fn.arguments);
            let parsed = {};
            let parseError = null;
            try { parsed = JSON.parse(argsText); if (!parsed || typeof parsed !== 'object') parsed = {}; }
            catch (_) { parseError = 'arguments JSON invalides'; }
            return { id: (c && c.id) || ('call-' + i), name: fn.name || '', argsText, args: parsed, parseError };
          });
          // E2-3 : llama.cpp (et certains fournisseurs) renvoie un bloc
          // "timings" (prompt_ms/predicted_ms). On le remonte TEL QUEL : le
          // banc peut alors separer vitesse de LECTURE du prompt et vitesse de
          // GENERATION sans rien estimer. Absent => null, jamais invente.
          resolve({ text: typeof msg.content === 'string' ? msg.content : '', toolCalls,
            usage: data.usage || null, timings: data.timings || null, invalidCall });
        });
      });
    } catch (e) { fail('provider_error', 'Erreur du fournisseur: ' + shortError(e)); return; }
    req.on('timeout', () => { try { req.destroy(new Error('timeout')); } catch (_) {} });
    req.on('error', (e) => {
      if (e && e.abortedByAgent) { const a = new Error('aborted'); a.code = 'aborted'; if (!done) { done = true; reject(a); } }
      else if (cfg.type === 'local') fail('runtime_offline', 'Runtime local hors ligne: ' + cfg.baseUrl + ' injoignable (' + shortError(e) + ').');
      else fail('provider_unreachable', 'Fournisseur cloud injoignable (' + shortError(e) + ').');
    });
    if (opts.onRequest) { try { opts.onRequest(req); } catch (_) {} }
    req.write(payload);
    req.end();
  });
}

// P48(4): wait for a supervised local-runtime restart. Called when a local
// call just failed with runtime_offline. Probes up to `attempts` times,
// `delayMs` apart (defaults 5 x 10s: 50s of sleep + fast probes, always
// <= 60s total), reporting each round through onProgress BEFORE sleeping
// so panels show "Runtime restarting, attempt n/5" for the whole wait.
// Keeps waiting when the runtime answers but no model is loaded yet (the
// supervisor re-triggers /reload after a restart: "up but loading" is
// progress, not a verdict). Any other probe verdict (bad_config,
// provider_error, ...) returns immediately: only a restart episode waits.
// opts: { attempts, delayMs, probeTimeoutMs, probeFn, sleep, onProgress,
// shouldAbort }. Resolves { recovered, probe, attemptsMade, aborted }.
// Never waits for cloud configs.
// P62-B1: horloge MONOTONE. Date.now() saute quand Windows se met en veille
// ou quand l heure systeme est ajustee : une fenetre d attente calculee avec
// Date.now() peut donc se terminer instantanement au reveil. hrtime ne bouge
// pas avec l heure systeme.
function monoMs() {
  try { return Number(process.hrtime.bigint() / 1000000n); } catch (_) { return Date.now(); }
}

// P62-B1: une fenetre d attente PARTAGEE. Le compteur ne repart jamais a
// zero : tous les appelants d un meme tour lisent la meme echeance.
function runtimeDeadline(budgetMs) {
  const now = monoMs();
  const budget = Number(budgetMs) > 0 ? Number(budgetMs) : 180000;
  return { start: now, end: now + budget, budgetMs: budget };
}

// P62-B1: attente pilotee par le TEMPS (et non par un nombre d essais).
// Sondages progressifs 1 s, 2 s, 4 s puis 5 s. Message unique en francais,
// avec le temps ecoule, pour que l utilisateur voie une progression reelle.
// P69-B5: le battement de coeur du runtime (port separe). Il repond meme
// pendant une generation : c'est ce qui distingue "occupe" de "mort".
// Resout {alive, busy, phase, call} ; jamais d'exception.
function probeHeartbeat(cfg, opts) {
  opts = opts || {};
  // P69-B6: a quel runtime appartenir ? Si l'appelant connait le port de
  // l'API, un battement qui en annonce un AUTRE n'est pas le notre : un
  // processus oublie sur 6001 ne doit jamais faire passer un mort pour vivant.
  let wantPort = null;
  try {
    if (cfg && cfg.baseUrl) wantPort = Number(new URL(String(cfg.baseUrl)).port) || null;
    else if (cfg && cfg.port) wantPort = Number(cfg.port) || null;
  } catch (_) { wantPort = null; }
  return new Promise((resolve) => {
    let base = String((cfg && cfg.hbUrl) || process.env.SUDO_HB_URL ||
      ('http://127.0.0.1:' + (process.env.SUDO_HB_PORT || 6001)));
    let url = null;
    try { url = new URL(joinUrl(base, '/hb')); } catch (_) { resolve({ alive: false, why: 'url' }); return; }
    const lib = pickLib(url);
    let done = false;
    const finish = (v) => { if (!done) { done = true; resolve(v); } };
    let req = null;
    try {
      req = lib.request({ hostname: url.hostname, port: url.port || 80, path: url.pathname,
        method: 'GET', timeout: opts.timeoutMs || 1500 }, (res) => {
        let raw = '';
        res.setEncoding('utf8');
        res.on('data', (c) => { raw += c; });
        res.on('end', () => {
          try {
            const d = JSON.parse(raw);
            const theirs = Number(d.runtime_port);
            const other = Number.isFinite(theirs) && theirs > 0 && wantPort && theirs !== wantPort;
            finish({ alive: res.statusCode === 200 && d.alive === true && !other,
              busy: !!d.busy, phase: d.phase || null, call: d.call || null,
              model: d.model || null, status: res.statusCode,
              runtime_port: Number.isFinite(theirs) ? theirs : null,
              why: other ? ('battement d\'un autre runtime (port ' + theirs + ', attendu ' + wantPort + ')') : null });
          } catch (_) { finish({ alive: false, why: 'reponse illisible' }); }
        });
      });
      req.on('timeout', () => { try { req.destroy(); } catch (_) {} finish({ alive: false, why: 'delai' }); });
      req.on('error', (e) => finish({ alive: false, why: String((e && e.message) || e) }));
      req.end();
    } catch (e) { finish({ alive: false, why: String((e && e.message) || e) }); }
  });
}

async function waitForRuntimeTimed(cfg, opts) {
  opts = opts || {};
  const probeFn = typeof opts.probeFn === 'function' ? opts.probeFn : probeProvider;
  const sleep = typeof opts.sleep === 'function' ? opts.sleep : ((ms) => new Promise((r) => setTimeout(r, ms)));
  const onProgress = typeof opts.onProgress === 'function' ? opts.onProgress : null;
  const shouldAbort = typeof opts.shouldAbort === 'function' ? opts.shouldAbort : null;
  const probeTimeoutMs = Number(opts.probeTimeoutMs) > 0 ? Number(opts.probeTimeoutMs) : 2000;
  const dl = opts.deadline && opts.deadline.end ? opts.deadline : runtimeDeadline(opts.budgetMs);
  if (!cfg || cfg.type !== 'local') {
    return { recovered: false, probe: null, attemptsMade: 0, aborted: false, elapsedMs: 0 };
  }
  const maxProbes = Number(opts.maxProbes) > 0 ? Number(opts.maxProbes) : 400;
  let lastProbe = null;
  let made = 0;
  let idx = 0;
  for (;;) {
    if (shouldAbort && shouldAbort()) {
      return { recovered: false, probe: lastProbe, attemptsMade: made, aborted: true, elapsedMs: monoMs() - dl.start };
    }
    const elapsedMs = monoMs() - dl.start;
    const leftMs = dl.end - monoMs();
    if (leftMs <= 0 || made >= maxProbes) break;
    if (onProgress) {
      const sec = Math.round(elapsedMs / 1000);
      const tot = Math.round(dl.budgetMs / 1000);
      try { onProgress(made + 1, null, 'Runtime indisponible, reprise automatique en cours (ecoule : ' + sec + ' s sur ' + tot + ' s)'); } catch (_) {}
    }
    // Sondage progressif : 1 s, 2 s, 4 s, puis 5 s au maximum.
    const step = idx === 0 ? 1000 : (idx === 1 ? 2000 : (idx === 2 ? 4000 : 5000));
    await sleep(Math.max(0, Math.min(step, leftMs)));
    idx += 1;
    if (shouldAbort && shouldAbort()) {
      return { recovered: false, probe: lastProbe, attemptsMade: made, aborted: true, elapsedMs: monoMs() - dl.start };
    }
    made += 1;
    let p = null;
    try { p = await probeFn(cfg, { timeoutMs: probeTimeoutMs }); }
    catch (e) { p = { ok: false, code: 'provider_error', error: String((e && e.message) || e) }; }
    lastProbe = p;
    if (p && p.ok) return { recovered: true, probe: p, attemptsMade: made, aborted: false, elapsedMs: monoMs() - dl.start };
    const code = (p && p.code) || 'provider_error';
    // P69-B5: si le battement de coeur repond, le runtime est VIVANT. Qu'il
    // soit occupe (generation) ou en chargement, il ne faut ni le declarer
    // indisponible ni le relancer : on attend, en le disant.
    if (code === 'runtime_offline' || code === 'no_model') {
      let hb = { alive: false };
      try { hb = await probeHeartbeat(cfg, { timeoutMs: Math.min(probeTimeoutMs, 1500) }); } catch (_) { hb = { alive: false }; }
      if (hb && hb.alive) {
        lastProbe = Object.assign({}, p, { code: 'runtime_busy', heartbeat: hb });
        if (onProgress) {
          const what = hb.busy
            ? ('generation en cours' + (hb.call && hb.call.prompt_tokens ? ' (' + hb.call.prompt_tokens + ' jetons)' : ''))
            : ('runtime vivant, phase ' + String(hb.phase || '?')); 
          try { onProgress(made + 1, null, 'Runtime vivant mais indisponible pour l instant : ' + what +
            ' - attente, aucune relance (ecoule : ' + Math.round((monoMs() - dl.start) / 1000) + ' s)'); } catch (_) {}
        }
        continue;   // on attend, on ne conclut pas
      }
    }
    // Seul un redemarrage merite d attendre : "aucun modele charge" est un
    // progres (le superviseur recharge), tout le reste est un verdict.
    if (code !== 'runtime_offline' && code !== 'no_model') {
      return { recovered: false, probe: p, attemptsMade: made, aborted: false, elapsedMs: monoMs() - dl.start, verdict: code };
    }
  }
  return { recovered: false, probe: lastProbe, attemptsMade: made, aborted: false,
    elapsedMs: monoMs() - dl.start, timedOut: true };
}

function waitForRuntime(cfg, opts) {
  opts = opts || {};
  // P62-B1: chemin TEMPS quand un budget (ou une echeance) est fourni, ou
  // quand l appelant le demande explicitement (timed: true). Les autres
  // appelants - harnais, tests historiques - gardent le chemin a compteur
  // d essais, pour rester deterministes et rapides.
  if (opts.timed === true || opts.budgetMs !== undefined || opts.deadline) {
    return waitForRuntimeTimed(cfg, opts);
  }
  const max = Number(opts.attempts) > 0 ? Math.floor(Number(opts.attempts)) : 5;
  const delayMs = Number(opts.delayMs) >= 0 ? Number(opts.delayMs) : 10000;
  const probeTimeoutMs = Number(opts.probeTimeoutMs) > 0 ? Number(opts.probeTimeoutMs) : 2000;
  const probeFn = typeof opts.probeFn === 'function' ? opts.probeFn : probeProvider;
  const sleep = typeof opts.sleep === 'function' ? opts.sleep : ((ms) => new Promise((r) => setTimeout(r, ms)));
  const onProgress = typeof opts.onProgress === 'function' ? opts.onProgress : null;
  const shouldAbort = typeof opts.shouldAbort === 'function' ? opts.shouldAbort : null;
  if (!cfg || cfg.type !== 'local') {
    return Promise.resolve({ recovered: false, probe: null, attemptsMade: 0, aborted: false });
  }
  // P56-stab: a port that is simply REFUSED (nothing listening) cannot come
  // back by itself: a supervised restart re-opens it in about a second. So we
  // probe immediately, then once 2 s later, and give up after two consecutive
  // refusals instead of burning the full 50 s budget. A runtime that ANSWERS
  // (even "no model loaded yet") keeps the full 5 x 10 s schedule: that is a
  // restart in progress, not a dead endpoint.
  // Only the production call sites opt in, and only when they did not pin an
  // explicit schedule: the documented 5 x 10 s budget stays the contract for
  // every caller that passes its own attempts (P48-D2).
  const quickRefused = opts.quickRefusedFail === true && !(Number(opts.attempts) > 0);
  const isRefused = (p) => !!(p && p.ok === false && p.code === 'runtime_offline' &&
    /ECONNREFUSED|refus|refused/i.test(String(p.error || '')));
  let refusedStreak = 0;
  return (async () => {
    let lastProbe = null;
    for (let n = 1; n <= max; n++) {
      if (shouldAbort && shouldAbort()) {
        return { recovered: false, probe: lastProbe, attemptsMade: n - 1, aborted: true };
      }
      if (onProgress) {
        try { onProgress(n, max, 'Runtime indisponible, reprise automatique en cours (essai ' + n + ' sur ' + max + ')'); } catch (_) {}
      }
      // First probe is immediate; after a refusal the next one comes fast.
      const waitMs = (quickRefused && n === 1) ? 0
        : ((quickRefused && refusedStreak > 0) ? Math.min(delayMs, 2000) : delayMs);
      await sleep(waitMs);
      if (shouldAbort && shouldAbort()) {
        return { recovered: false, probe: lastProbe, attemptsMade: n, aborted: true };
      }
      let p = null;
      try { p = await probeFn(cfg, { timeoutMs: probeTimeoutMs }); }
      catch (e) { p = { ok: false, code: 'provider_error', error: String((e && e.message) || e) }; }
      lastProbe = p;
      if (p && p.ok) return { recovered: true, probe: p, attemptsMade: n, aborted: false };
      const code = (p && p.code) || 'provider_error';
      if (quickRefused && isRefused(p)) {
        refusedStreak += 1;
        if (refusedStreak >= 2) {
          // Dead endpoint, twice, nothing came back: honest verdict, fast.
          return { recovered: false, probe: p, attemptsMade: n, aborted: false, refused: true };
        }
      } else {
        refusedStreak = 0;
      }
      if (code !== 'runtime_offline' && code !== 'no_model') {
        return { recovered: false, probe: p, attemptsMade: n, aborted: false };
      }
    }
    return { recovered: false, probe: lastProbe, attemptsMade: max, aborted: false };
  })();
}
