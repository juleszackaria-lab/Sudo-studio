#!/usr/bin/env node
/**
 * SUDO STUDIO - P74-8 : aucun compte livre, aucun jeton sans identifiants.
 *
 * Ce que l'on prouve (backend REEL lance sur un port libre, mode production) :
 *   1. un appel SANS jeton est refuse (401) ;
 *   2. /api/auth/dev-token est refuse (403) ;
 *   3. admin / admin123 (l'ancien compte livre) ne donne AUCUN jeton ;
 *   4. un jeton forge avec l'ancien secret publie est refuse ;
 *   5. le premier lancement annonce first_launch et permet de CREER le compte ;
 *   6. le compte cree fonctionne (bon mot de passe) et refuse le mauvais ;
 *   7. le jeton local de l'installation (fichier 0600) ouvre l'API.
 *
 * Controle negatif : avec SUDO_ALLOW_INSECURE_AUTH=1 (mode tests explicite),
 * l'appel sans jeton passe — c'est bien la garde qui bloque, pas autre chose.
 *
 * ASCII only. Duree : environ 3 s.
 */
'use strict';

const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const BACKEND = path.join(__dirname, '..');

// Petit projet reel : la route analyse le DISQUE (plus de chiffres inventes).
const PROJ = fs.mkdtempSync(path.join(os.tmpdir(), 'p74proj-'));
fs.mkdirSync(path.join(PROJ, 'src'), { recursive: true });
fs.writeFileSync(path.join(PROJ, 'README.md'), '# p74\n');
fs.writeFileSync(path.join(PROJ, 'src', 'a.js'), '// TODO: x\nconsole.log(1);\n');

let pass = 0;
const fails = [];
function check(name, cond, detail) {
  if (cond) { pass += 1; console.log('ok - ' + name); }
  else { fails.push(name + (detail ? ' :: ' + detail : '')); console.log('FAIL ' + name + (detail ? ' :: ' + detail : '')); }
}

function req(port, method, p, body, headers) {
  return new Promise((resolve) => {
    const data = body === undefined ? null : JSON.stringify(body);
    const r = http.request({ host: '127.0.0.1', port, path: p, method,
      headers: Object.assign({ 'Content-Type': 'application/json' },
        data ? { 'Content-Length': Buffer.byteLength(data) } : {}, headers || {}) }, (res) => {
      let raw = '';
      res.on('data', (c) => { raw += c; });
      res.on('end', () => {
        let json = null;
        try { json = JSON.parse(raw); } catch (_) { json = null; }
        resolve({ status: res.statusCode, body: json, raw });
      });
    });
    r.on('error', (e) => resolve({ status: 0, body: null, raw: String(e.message) }));
    if (data) r.write(data);
    r.end();
  });
}

function startBackend(env) {
  const port = 5600 + Math.floor(Math.random() * 300);
  const proc = spawn(process.execPath, ['server.js'], {
    cwd: BACKEND, env: Object.assign({}, process.env, { PORT: String(port) }, env),
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let out = '';
  proc.stdout.on('data', (c) => { out += c; });
  proc.stderr.on('data', (c) => { out += c; });
  return new Promise((resolve) => {
    const t0 = Date.now();
    const iv = setInterval(async () => {
      const h = await req(port, 'GET', '/api/health');
      const h2 = h.status === 0 ? await req(port, 'GET', '/health') : h;
      if ((h.status && h.status < 500) || (h2.status && h2.status < 500) || Date.now() - t0 > 25000) {
        clearInterval(iv);
        resolve({ port, proc, out: () => out, stop: () => { try { proc.kill('SIGKILL'); } catch (_) {} } });
      }
    }, 250);
  });
}

(async () => {
  // ---------------------------------------------------------- 1. production
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'p74auth-'));
  const srv = await startBackend({ NODE_ENV: 'production', SUDO_STUDIO_HOME: home, SUDO_PRODUCT: '1',
    SUDO_ALLOW_INSECURE_AUTH: '' });
  try {
    const anon = await req(srv.port, 'POST', '/api/project/analyze', { projectPath: PROJ });
    check('1 sans jeton, l API refuse (401)', anon.status === 401, 'status=' + anon.status + ' ' + anon.raw.slice(0, 120));

    const dev = await req(srv.port, 'GET', '/api/auth/dev-token');
    check('2 /api/auth/dev-token est refuse (403)', dev.status === 403, 'status=' + dev.status);

    const legacy = await req(srv.port, 'POST', '/api/auth/login', { username: 'admin', password: 'admin123' });
    check('3 admin/admin123 ne donne aucun jeton',
      legacy.status === 409 || legacy.status === 401,
      'status=' + legacy.status + ' ' + JSON.stringify(legacy.body).slice(0, 140));
    check('3b aucune reponse ne contient de jeton',
      !(legacy.body && legacy.body.token), JSON.stringify(legacy.body || {}).slice(0, 120));

    // jeton forge avec l'ancien secret publie dans le code
    let forged = '';
    try {
      const jwt = require(path.join(BACKEND, 'node_modules', 'jsonwebtoken'));
      forged = jwt.sign({ username: 'admin', role: 'admin' }, 'sudo-studio-local-dev-secret-2024', { expiresIn: '1h' });
    } catch (e) { forged = ''; }
    if (forged) {
      const f = await req(srv.port, 'POST', '/api/project/analyze', { projectPath: PROJ }, { Authorization: 'Bearer ' + forged });
      check('4 un jeton forge avec l ancien secret publie est refuse', f.status === 401, 'status=' + f.status);
    } else {
      check('4 un jeton forge avec l ancien secret publie est refuse', false, 'jsonwebtoken indisponible');
    }

    const st = await req(srv.port, 'GET', '/api/auth/status');
    check('5 premier lancement annonce (first_launch, aucun compte)',
      st.body && st.body.first_launch === true && st.body.accounts === 0 &&
      st.body.devTokenAvailable === false,
      JSON.stringify(st.body || {}).slice(0, 160));

    const weak = await req(srv.port, 'POST', '/api/auth/register', { username: 'patron', password: 'court' });
    check('5b un mot de passe faible est refuse', weak.status === 400, 'status=' + weak.status);

    const reg = await req(srv.port, 'POST', '/api/auth/register', { username: 'patron', password: 'SudoP74solide1' });
    check('6 creation du compte administrateur au premier lancement (201 + jeton)',
      reg.status === 201 && !!(reg.body && reg.body.token), 'status=' + reg.status);

    const again = await req(srv.port, 'POST', '/api/auth/register', { username: 'autre', password: 'SudoP74solide2' });
    check('6b la creation n est possible qu une fois', again.status === 409, 'status=' + again.status);

    const bad = await req(srv.port, 'POST', '/api/auth/login', { username: 'patron', password: 'mauvais123' });
    check('6c mauvais mot de passe refuse (401)', bad.status === 401, 'status=' + bad.status);

    const good = await req(srv.port, 'POST', '/api/auth/login', { username: 'patron', password: 'SudoP74solide1' });
    check('6d bon mot de passe accepte', good.status === 200 && !!(good.body && good.body.token), 'status=' + good.status);

    const tokFile = path.join(home, 'backend', 'token');
    const exists = fs.existsSync(tokFile);
    const localTok = exists ? fs.readFileSync(tokFile, 'utf8').trim() : '';
    check('7 le jeton local de l installation existe (32+ octets)', exists && localTok.length >= 32,
      'len=' + localTok.length);
    const withLocal = await req(srv.port, 'POST', '/api/project/analyze', { projectPath: PROJ },
      { Authorization: 'Bearer ' + localTok });
    check('7b le jeton local ouvre l API', withLocal.status === 200, 'status=' + withLocal.status);

    const accounts = path.join(home, 'backend', 'accounts.json');
    const acct = fs.existsSync(accounts) ? fs.readFileSync(accounts, 'utf8') : '';
    check('7c le mot de passe n est jamais stocke en clair',
      acct.includes('$2') && !acct.includes('SudoP74solide1'), acct.slice(0, 80));
  } finally {
    srv.stop();
  }

  // ------------------------------------------------- 2. controle negatif
  const home2 = fs.mkdtempSync(path.join(os.tmpdir(), 'p74auth2-'));
  const srv2 = await startBackend({ NODE_ENV: 'development', SUDO_STUDIO_HOME: home2,
    SUDO_PRODUCT: '', SUDO_ALLOW_INSECURE_AUTH: '1' });
  try {
    const anon2 = await req(srv2.port, 'POST', '/api/project/analyze', { projectPath: PROJ });
    check('N CONTROLE NEGATIF : avec SUDO_ALLOW_INSECURE_AUTH=1 l appel sans jeton passe (c est la garde qui bloque)',
      anon2.status === 200, 'status=' + anon2.status);
  } finally {
    srv2.stop();
  }

  console.log('');
  console.log('P74 authentification honnete : ' + pass + ' checks passed, ' + fails.length + ' failed');
  for (const f of fails) console.log('  FAIL ' + f);
  process.exit(fails.length ? 1 : 0);
})().catch((e) => {
  console.log('FAIL harness :: ' + String((e && e.stack) || e).slice(0, 600));
  process.exit(1);
});
