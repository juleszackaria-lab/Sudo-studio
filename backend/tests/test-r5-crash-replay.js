#!/usr/bin/env node
/**
 * R5-B : plantage natif INJECTE pendant un appel de generation.
 *
 * Le moteur (faux, _fake_engine_crash.py) meurt en plein appel K fois.
 * On verifie : l'API ne tombe pas, un plantage isole est REJOUE une fois
 * et reussit, un plantage repete donne un 503 explicite (rejoue=true),
 * le palier de repli monte (batch/threads, puis variante compat) et est
 * journalise. Controle negatif : sans rejeu, le meme plantage = 503 sans
 * tentative.
 */
'use strict';
const { spawn, spawnSync } = require('child_process');
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.resolve(__dirname, '..', '..');
const RUNTIME = path.join(ROOT, 'backend', 'runtime');
let pass = 0;
const failures = [];
function check(name, cond, detail) {
  if (cond) { pass += 1; console.log('ok - ' + name); }
  else { failures.push(name); console.log('FAIL ' + name + (detail ? ' :: ' + detail : '')); }
}
function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }
function freePort() {
  return new Promise((res) => { const s = require('net').createServer();
    s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); });
}
function req(port, method, p, body, timeoutMs) {
  return new Promise((resolve) => {
    const data = body ? JSON.stringify(body) : null;
    const r = http.request({ host: '127.0.0.1', port, path: p, method, timeout: timeoutMs || 60000,
      headers: data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {} },
      (res) => { let raw = ''; res.on('data', (c) => { raw += c; });
        res.on('end', () => { let j = null; try { j = JSON.parse(raw); } catch (e) { /* non JSON */ }
          resolve({ status: res.statusCode, json: j, raw }); }); });
    r.on('error', (e) => resolve({ status: 0, json: null, raw: String(e) }));
    r.on('timeout', () => { r.destroy(); resolve({ status: 0, json: null, raw: 'timeout' }); });
    if (data) r.write(data);
    r.end();
  });
}
async function waitUp(port, timeoutMs) {
  const t0 = Date.now();
  while (Date.now() - t0 < (timeoutMs || 30000)) {
    const r = await req(port, 'GET', '/health', undefined, 3000);
    if (r.status === 200) return r;
    await sleep(300);
  }
  return null;
}
const CHAT = { messages: [{ role: 'user', content: 'bonjour' }], max_tokens: 8 };

async function startFront(crashTimes, tag) {
  const logs = fs.mkdtempSync(path.join(os.tmpdir(), 'r5-crash-' + tag + '-'));
  const crashFile = path.join(logs, 'crash.count');
  const envLog = path.join(logs, 'engine-env.jsonl');
  fs.writeFileSync(crashFile, String(crashTimes));
  const apiPort = await freePort();
  const enginePort = await freePort();
  const env = Object.assign({}, process.env, {
    SUDO_STUDIO_LOGS: logs, PYTHONUNBUFFERED: '1', PYTHONPATH: RUNTIME,
    SUDO_ENGINE_CMD: path.join(__dirname, '_fake_engine_crash.py'),
    CRASH_FILE: crashFile, CRASH_ENV_LOG: envLog,
  });
  const front = spawn(process.env.PYTHON_BIN || 'python3',
    [path.join(RUNTIME, 'api_front.py'), '--port', String(apiPort), '--engine-port', String(enginePort)],
    { env, stdio: ['ignore', 'pipe', 'pipe'] });
  front.stdout.on('data', () => {}); front.stderr.on('data', () => {});
  const h = await waitUp(apiPort, 40000);
  const stop = () => { try { front.kill('SIGTERM'); } catch (e) { /* deja arrete */ } };
  return { apiPort, logs, envLog, front, h, stop };
}

(async () => {
  const hasFlask = spawnSync(process.env.PYTHON_BIN || 'python3', ['-c', 'import flask, requests'], { encoding: 'utf8' });
  if (hasFlask.status !== 0) {
    console.log('SKIP test-r5-crash-replay.js - Flask/requests absents.');
    process.exit(0);
  }

  // ---- A : un seul plantage pendant l'appel -> rejeu reussi -----------
  const A = await startFront(1, 'a');
  check('A0 le front repond au demarrage', !!A.h);
  const a1 = await req(A.apiPort, 'POST', '/v1/chat/completions', CHAT, 90000);
  check('A1 plantage isole : la requete est REJOUEE et reussit (200)',
    a1.status === 200 && a1.json && a1.json.choices, 'status=' + a1.status + ' ' + a1.raw.slice(0, 200));
  const aHealth = await req(A.apiPort, 'GET', '/health', undefined, 5000);
  check('A2 l API est restee vivante pendant et apres le plantage', aHealth.status === 200);
  check('A3 le front n a jamais quitte', A.front.exitCode === null, 'exit=' + A.front.exitCode);
  const aLog = fs.existsSync(path.join(A.logs, 'runtime-front.log'))
    ? fs.readFileSync(path.join(A.logs, 'runtime-front.log'), 'utf8') : '';
  check('A4 journal : plantage nomme, rejeu journalise, reussite journalisee',
    /MOTEUR MORT :[^\n]*repli=1/.test(aLog) && /REJEU UNIQUE de \/v1\/chat\/completions/.test(aLog)
    && /REJEU REUSSI/.test(aLog), aLog.slice(-600));
  const aEnv = fs.existsSync(A.envLog) ? fs.readFileSync(A.envLog, 'utf8').trim().split('\n').map(JSON.parse) : [];
  check('A5 palier de repli 1 transmis au moteur relance (lot et threads plafonnes)',
    aEnv.length >= 2 && aEnv[aEnv.length - 1].retry_level === '1' && aEnv[aEnv.length - 1].n_batch_cap === '128'
    && !!aEnv[aEnv.length - 1].n_threads_cap, JSON.stringify(aEnv));
  A.stop();

  // ---- B : plantages repetes -> 503 explicite, API vivante, palier 2 -----
  const B = await startFront(99, 'b');
  const b1 = await req(B.apiPort, 'POST', '/v1/chat/completions', CHAT, 120000);
  check('B1 plantages repetes : 503 explicite (pas une connexion coupee)', b1.status === 503,
    'status=' + b1.status + ' ' + b1.raw.slice(0, 200));
  check('B2 le message dit « moteur d inference redemarre » et que la requete a ete rejouee',
    !!b1.json && /Moteur d'inference redemarre/.test(b1.json.error.message) && b1.json.error.replayed === true,
    b1.raw.slice(0, 300));
  const bHealth = await req(B.apiPort, 'GET', '/health', undefined, 5000);
  check('B3 l API repond encore apres des plantages repetes', bHealth.status === 200);
  // la relance est asynchrone : on attend (borne) que le palier 2 soit atteint
  let bEnv = [];
  for (let i = 0; i < 60; i += 1) {
    bEnv = fs.existsSync(B.envLog) ? fs.readFileSync(B.envLog, 'utf8').trim().split('\n').map(JSON.parse) : [];
    if (bEnv.some((e) => e.variant === 'compat')) break;
    await sleep(500);
  }
  check('B4 palier 2 : variante CPU « compat » demandee au moteur relance',
    bEnv.some((e) => e.variant === 'compat' && e.retry_level === '2'), JSON.stringify(bEnv));
  B.stop();

  // ---- C : controle negatif : le message ne doit pas etre rejoue en streaming -----
  const C = await startFront(99, 'c');
  const c1 = await req(C.apiPort, 'POST', '/v1/chat/completions', Object.assign({ stream: true }, CHAT), 120000);
  check('C1 flux (stream) : pas de rejeu, 503 avec replayed=false',
    c1.status === 503 && !!c1.json && c1.json.error.replayed === false, 'status=' + c1.status + ' ' + c1.raw.slice(0, 200));
  C.stop();

  await sleep(300);
  console.log('');
  if (failures.length) {
    console.log('R5 crash/replay: ' + failures.length + ' FAIL (' + pass + ' ok)');
    process.exit(1);
  }
  console.log('R5 crash/replay: ' + pass + ' checks passed (all green)');
})();
