// Harnais de preuve R23 sur la base INTEGREE (main distant + correctifs R1/R23).
// Pas une suite de tests : il execute le vrai code et imprime les sorties utiles.
const { spawn } = require('child_process');
const http = require('http');
const crypto = require('crypto');
const fs = require('fs'); const os = require('os'); const path = require('path');

const ROOT = '/home/user/push-main';
const PORT = 6601; const HOST = '127.0.0.1';
const TOKEN = crypto.randomBytes(16).toString('hex');
const STORE = fs.mkdtempSync(path.join(os.tmpdir(), 'r23i-s-'));
const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'r23i-h-'));
const LOGS = fs.mkdtempSync(path.join(os.tmpdir(), 'r23i-l-'));
const PROJ = fs.mkdtempSync(path.join(os.tmpdir(), 'r23i-p-'));
fs.writeFileSync(path.join(PROJ, 'notes.txt'), 'alpha\n');

function api(port, method, p, body, token) {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? null : JSON.stringify(body);
    const req = http.request({ host: HOST, port, path: p, method, timeout: 25000,
      headers: Object.assign({ Authorization: 'Bearer ' + (token || TOKEN) }, payload ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {}) },
      (res) => { let raw = ''; res.on('data', (c) => { raw += c; });
        res.on('end', () => { let j = null; try { j = raw ? JSON.parse(raw) : null; } catch (_) { j = { _raw: raw.slice(0, 200) }; } resolve({ status: res.statusCode, body: j }); }); });
    req.on('timeout', () => { try { req.destroy(new Error('timeout')); } catch (_) {} });
    req.on('error', reject);
    if (payload) req.write(payload); req.end();
  });
}
function envoyer(sid, prompt) {
  return new Promise((resolve, reject) => {
    const payload = JSON.stringify({ prompt });
    const req = http.request({ host: HOST, port: PORT, path: '/sessions/' + sid + '/messages', method: 'POST', timeout: 25000,
      headers: { Authorization: 'Bearer ' + TOKEN, 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload), Accept: 'text/event-stream' } },
      (res) => { let raw = ''; res.on('data', (c) => { raw += c; });
        res.on('end', () => {
          const evs = [];
          for (const bloc of raw.split('\n\n')) {
            const t = bloc.match(/^event: (.+)$/m); const d = bloc.match(/^data: (.*)$/m);
            if (t && d) { let o = null; try { o = JSON.parse(d[1]); } catch (_) { o = {}; } evs.push({ type: t[1], data: o }); }
          }
          resolve({ status: res.statusCode, events: evs });
        }); });
    req.on('timeout', () => { try { req.destroy(new Error('timeout')); } catch (_) {} });
    req.on('error', reject);
    req.write(payload); req.end();
  });
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const enfants = [];

(async () => {
  // ---- runtime python REEL (etat du modele, point 1) ----------------------
  const rt = spawn('python3', [path.join(ROOT, 'backend/runtime/server.enterprise.py'), '--host', HOST, '--port', '6610'],
    { env: Object.assign({}, process.env, { SUDO_STUDIO_HOME: HOME, SUDO_STUDIO_LOGS: LOGS }), stdio: ['ignore', 'pipe', 'pipe'] });
  enfants.push(rt);
  let rtErr = ''; rt.stderr.on('data', (d) => { rtErr += d; });
  for (let i = 0; i < 50; i++) { await sleep(200); try { const h = await api(6610, 'GET', '/health', undefined, 'x'); if (h.status === 200) break; } catch (_) {} }
  const h = await api(6610, 'GET', '/health', undefined, 'x');
  console.log('[1] runtime REEL  /health -> model.state = ' + JSON.stringify(h.body && h.body.model && h.body.model.state) +
    ' | loading_seconds = ' + JSON.stringify(h.body && h.body.model && h.body.model.loading_seconds) +
    ' | ram_dispo = ' + JSON.stringify(h.body && h.body.system && h.body.system.ram_available_gb));
  const c = await api(6610, 'POST', '/v1/chat/completions', { messages: [{ role: 'user', content: 'bonjour' }] }, 'x');
  console.log('[1] POST /v1/chat/completions -> HTTP ' + c.status + ' ' + JSON.stringify(c.body));

  // ---- serveur agent REEL -------------------------------------------------
  const ag = spawn('node', [path.join(ROOT, 'sudo-agent/src/server.js')], {
    env: Object.assign({}, process.env, {
      SUDO_AGENT_TOKEN: TOKEN, SUDO_AGENT_PORT: String(PORT),
      SUDO_AGENT_PROVIDER: JSON.stringify({ type: 'local', baseUrl: 'http://' + HOST + ':6610', model: 'Qwen2.5-Coder-1.5B-Q4_K_M' }),
      SUDO_STUDIO_HOME: HOME, SUDO_STUDIO_LOGS: LOGS, SUDO_AGENT_STORE: STORE, SUDO_AGENT_RUNTIME_WAIT_MS: '2000',
    }), stdio: ['ignore', 'pipe', 'pipe'] });
  enfants.push(ag);
  let agErr = ''; ag.stderr.on('data', (d) => { agErr += d; });
  for (let i = 0; i < 60; i++) { await sleep(200); try { const x = await api(PORT, 'GET', '/health'); if (x.status === 200) break; } catch (_) {} }
  console.log('[4] agent demarre : HTTP ' + (await api(PORT, 'GET', '/health')).status);

  // ---- point 4 : /profile (meme source que l agent) ------------------------
  const pr = await api(PORT, 'GET', '/profile');
  console.log('[4] GET /profile -> ' + JSON.stringify({ profile: pr.body.profile, libelle: pr.body.libelle, raison: pr.body.raison,
    source: pr.body.source, fichier_lu: pr.body.fichier_lu }));
  const prNo = await api(PORT, 'GET', '/profile', undefined, 'mauvais-jeton');
  console.log('[4] GET /profile sans jeton -> HTTP ' + prNo.status);

  // ---- point 5 : 1+1 et 2+298 affiches ------------------------------------
  const s = await api(PORT, 'POST', '/sessions', { title: 'preuve R23', projectRoot: PROJ });
  const sid = s.body.id || (s.body.session && s.body.session.id);
  const lib = require(path.join(ROOT, 'sudo-agent/src/libelles.js'));
  for (const q of ['1+1', '2+298']) {
    const r = await envoyer(sid, q);
    const done = (r.events.find((e) => e.type === 'turn.done') || {}).data || {};
    const sess = await api(PORT, 'GET', '/sessions/' + sid);
    const msgs = ((sess.body && sess.body.messages) || []).filter((m) => m.role === 'assistant');
    console.log('[5] ' + JSON.stringify(q) + ' -> message affiche ' + JSON.stringify(String((msgs.slice(-1)[0] || {}).content || '').slice(0, 80)) +
      ' | statut affiche "' + lib.libelle(done.status) + '" | raison "' + lib.libelle(done.reason) + '"');
  }

  // ---- point 7 : journal de demarrage -------------------------------------
  console.log('[7] journal de demarrage (logs/startup.jsonl) :');
  try {
    for (const l of fs.readFileSync(path.join(HOME, 'logs', 'startup.jsonl'), 'utf8').trim().split('\n')) console.log('    ' + l);
  } catch (e) { console.log('    absent (' + e.message + ')'); }

  // ---- point 3 : audit, fichiers d exemple ---------------------------------
  const biz = require(path.join(ROOT, 'sudo-agent/src/biz.js'));
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'r23i-a-'));
  fs.mkdirSync(path.join(d, 'backend'));
  const stripe = 'sk_live_' + 'abcdefghijklmnopqrstuvwxyz123456';
  fs.writeFileSync(path.join(d, 'backend', '.env.example'), 'CLE_API=' + stripe + '\n');
  fs.writeFileSync(path.join(d, 'backend', '.env'), 'CLE_API=' + stripe + '\n');
  const au = biz.secaudit(d);
  console.log('[3] secrets averes   : ' + JSON.stringify(au.secrets.map((x) => x.rel + ':' + x.line + ' corrigeable=' + x.autoFixable)));
  console.log('[3] fichiers exemple : ' + JSON.stringify((au.secretsModeles || []).map((x) => x.rel + ':' + x.line + ' confiance=' + x.confidence + ' corrigeable=' + x.autoFixable)));

  // ---- point 3 bis : corrige ne touche jamais un fichier d exemple --------
  const tools = require(path.join(ROOT, 'sudo-agent/src/tools.js'));
  // la garde se prouve sur un fichier d exemple ordinaire
  fs.writeFileSync(path.join(d, 'backend', '.env.example'), 'CLE_API=a-remplir\n');
  const av = fs.readFileSync(path.join(d, 'backend', '.env.example'), 'utf8');
  const ctx = { root: d, home: d, sessionId: 's', session: { meta: { readFiles: ['backend/.env.example'] } },
    store: { update: () => null, get: () => null }, autoFix: true };
  const r = await tools.executeTool(ctx, 'edit', { file: 'backend/.env.example', old: 'CLE_API=', new: 'CLE_API=x' }, { preApproved: true });
  console.log('[3] corrige -> edit .env.example : ' + r.status + ' | ' + String(r.reason).slice(0, 120));
  console.log('[3] fichier intact ? ' + (fs.readFileSync(path.join(d, 'backend', '.env.example'), 'utf8') === av));

  // ---- point 5 bis : plus aucun code interne -------------------------------
  for (const code of ['p70_fast', 'await_choice', 'max_iters', 'runtime_offline', 'model_loading', 'CodeInconnu']) {
    console.log('[5] libelle(' + JSON.stringify(code) + ') = ' + JSON.stringify(lib.libelle(code)));
  }

  for (const e of enfants) { try { e.kill('SIGKILL'); } catch (_) {} }
})().catch((e) => { console.log('ERREUR', e && e.stack); for (const x of enfants) { try { x.kill('SIGKILL'); } catch (_) {} } process.exit(1); });
