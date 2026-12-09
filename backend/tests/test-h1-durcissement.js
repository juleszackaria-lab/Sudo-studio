#!/usr/bin/env node
/**
 * SUDO STUDIO - H1 : durcissement et dette technique (audit 7.1 a 7.9).
 *
 * Ce que l'on prouve, avec le backend REEL et des fichiers REELS :
 *
 *   A. aucune dependance cloud/analyse en production, et le controle echoue
 *      bien si on en remet une ;
 *   B. authentification exigee SANS NODE_ENV, identifiants vides refuses,
 *      ecoute 127.0.0.1 par defaut (rien de joignable sur l'IP reseau),
 *      mode reseau refuse sans compte, avertissement visible en mode dev ;
 *   C. aucun compte livre (admin/admin123 ne connecte pas), ancien mot de
 *      passe publie -> changement obligatoire, puis connexion normale ;
 *   D. avis signes : import desactive et DIT, script de cle present ;
 *   E. sources uniques : editions.json et version.json identiques partout,
 *      section pkg presente dans backend/package.json ;
 *   G. scripts : README present, scripts archives reellement non appeles.
 *
 * ASCII only. Duree : quelques secondes (trois demarrages de backend).
 */
'use strict';

const assert = require('assert');
const bcrypt = require('bcryptjs');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const { spawn, spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..', '..');
const BACKEND = path.join(__dirname, '..');

let pass = 0;
const fails = [];
function check(name, cond, detail) {
  if (cond) { pass += 1; console.log('ok - ' + name); }
  else { fails.push(name + (detail ? ' :: ' + detail : '')); console.log('FAIL ' + name + (detail ? ' :: ' + detail : '')); }
}

function req(port, method, p, body, headers, host) {
  return new Promise((resolve) => {
    const data = body === undefined ? null : JSON.stringify(body);
    const r = http.request({
      host: host || '127.0.0.1', port, path: p, method, timeout: 8000,
      headers: Object.assign({ 'Content-Type': 'application/json' },
        data ? { 'Content-Length': Buffer.byteLength(data) } : {}, headers || {}),
    }, (res) => {
      let raw = '';
      res.on('data', (c) => { raw += c; });
      res.on('end', () => {
        let json = null;
        try { json = JSON.parse(raw); } catch (_) { json = null; }
        resolve({ status: res.statusCode, body: json, raw });
      });
    });
    r.on('error', (e) => resolve({ status: 0, body: null, raw: String(e.message) }));
    r.on('timeout', () => { r.destroy(); resolve({ status: 0, body: null, raw: 'timeout' }); });
    if (data) r.write(data);
    r.end();
  });
}

function startBackend(env) {
  const port = 5700 + Math.floor(Math.random() * 300);
  const proc = spawn(process.execPath, ['server.js'], {
    cwd: BACKEND,
    env: Object.assign({}, process.env, { PORT: String(port) }, env),
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let out = '';
  proc.stdout.on('data', (c) => { out += c; });
  proc.stderr.on('data', (c) => { out += c; });
  return new Promise((resolve) => {
    const t0 = Date.now();
    const iv = setInterval(async () => {
      const h = await req(port, 'GET', '/api/system/health');
      const h2 = h.status === 0 ? await req(port, 'GET', '/api/health') : h;
      if ((h.status && h.status < 500) || (h2.status && h2.status < 500) || proc.exitCode !== null || Date.now() - t0 > 30000) {
        clearInterval(iv);
        resolve({ port, proc, out: () => out, stop: () => { try { proc.kill('SIGKILL'); } catch (_) {} } });
      }
    }, 200);
  });
}

function waitExit(env, ms) {
  return new Promise((resolve) => {
    const proc = spawn(process.execPath, ['server.js'], {
      cwd: BACKEND,
      env: Object.assign({}, process.env, { PORT: '5999' }, env),
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    proc.stdout.on('data', (c) => { out += c; });
    proc.stderr.on('data', (c) => { out += c; });
    const t = setTimeout(() => { try { proc.kill('SIGKILL'); } catch (_) {} }, ms || 20000);
    proc.on('exit', (code) => { clearTimeout(t); resolve({ code, out }); });
  });
}

/** Adresse d'ecoute reelle du PID donne, lue dans la table des sockets. */
function bindAddressOf(pid, port) {
  try {
    const r = spawnSync('ss', ['-ltnp'], { encoding: 'utf8' });
    if (r.status !== 0 || !r.stdout) return null;
    const lines = r.stdout.split('\n').filter((l) => new RegExp(':' + port + '\\s').test(l));
    const mine = lines.filter((l) => l.indexOf('pid=' + pid + ',') !== -1 || l.indexOf('pid=' + pid + ')') !== -1);
    if (!mine.length) return null;
    const m = /LISTEN\s+\d+\s+(\S+):(\d+)/.exec(mine[0]);
    if (!m) return null;
    return m[1].replace(/^\[|\]$/g, '');
  } catch (_) { return null; }
}

function nonLoopbackIPv4() {
  const ifs = os.networkInterfaces();
  for (const name of Object.keys(ifs)) {
    for (const a of ifs[name] || []) {
      if (a.family === 'IPv4' && !a.internal) return a.address;
    }
  }
  return null;
}

(async () => {
  // ======================================================= A. dependances cloud
  {
    const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'ci', 'check-deps-blacklist.js')], { encoding: 'utf8' });
    check('A1 la liste noire passe sur le depot', r.status === 0, (r.stdout || '').trim().slice(0, 160));

    // La fumee du paquet a trouve le vrai piege : dans l'extension "live" du
    // paquet, seuls extension.js, package.json et src/ sont copies. La table
    // des editions doit donc vivre DANS src/. On simule cette mise en page.
    {
      const live = fs.mkdtempSync(path.join(os.tmpdir(), 'h1live-'));
      const dest = path.join(live, 'sudo-ai');
      fs.mkdirSync(dest, { recursive: true });
      fs.copyFileSync(path.join(ROOT, 'sudo-ai-extension', 'extension.js'), path.join(dest, 'extension.js'));
      fs.copyFileSync(path.join(ROOT, 'sudo-ai-extension', 'package.json'), path.join(dest, 'package.json'));
      fs.cpSync(path.join(ROOT, 'sudo-ai-extension', 'src'), path.join(dest, 'src'), { recursive: true });
      let loaded = null;
      try { loaded = require(path.join(dest, 'src', 'license', 'license.js')); } catch (e) { loaded = null; }
      check('E9 la table des editions est livree DANS src/ (mise en page extension live)',
        !!(loaded && loaded.EDITIONS && loaded.EDITIONS.enterprise),
        loaded ? 'ok' : 'require impossible dans la mise en page live');
    }

    const pkg = JSON.parse(fs.readFileSync(path.join(BACKEND, 'package.json'), 'utf8'));
    const deps = Object.keys(pkg.dependencies || {});
    check('A2 firebase-admin absent des dependances du backend', deps.indexOf('firebase-admin') === -1, deps.join(','));
    check('A3 le code mort config/firebase.js a disparu', !fs.existsSync(path.join(BACKEND, 'config', 'firebase.js')));

    // Controle negatif : on reintroduit la dependance dans une COPIE du depot.
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'h1bl-'));
    fs.mkdirSync(path.join(tmp, 'scripts', 'ci'), { recursive: true });
    fs.mkdirSync(path.join(tmp, 'backend'), { recursive: true });
    fs.copyFileSync(path.join(ROOT, 'scripts', 'ci', 'check-deps-blacklist.js'), path.join(tmp, 'scripts', 'ci', 'check-deps-blacklist.js'));
    fs.writeFileSync(path.join(tmp, 'backend', 'package.json'), JSON.stringify({ dependencies: { 'firebase-admin': '^11.0.0' } }));
    const bad = spawnSync(process.execPath, [path.join(tmp, 'scripts', 'ci', 'check-deps-blacklist.js')], { encoding: 'utf8' });
    check('A4 une reintroduction de firebase-admin fait ECHOUER le controle', bad.status === 1 && /firebase-admin/.test(bad.stdout || ''),
      'status=' + bad.status + ' ' + (bad.stdout || '').slice(0, 140));
  }

  // ============================================ B/C. backend reel, sans NODE_ENV
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'h1auth-'));
  const envDefault = { SUDO_STUDIO_HOME: home, NODE_ENV: '', SUDO_DEV_NO_AUTH: '', SUDO_ALLOW_INSECURE_AUTH: '', SUDO_BACKEND_HOST: '' };
  const srv = await startBackend(envDefault);
  try {
    const anon = await req(srv.port, 'POST', '/api/project/analyze', { projectPath: ROOT });
    check('B1 sans NODE_ENV, un appel sans jeton est refuse (401)', anon.status === 401, 'status=' + anon.status + ' ' + anon.raw.slice(0, 120));

    const anon2 = await req(srv.port, 'GET', '/api/models/list');
    check('B2 une route de lecture sans jeton est refusee aussi', anon2.status === 401, 'status=' + anon2.status);

    const empty = await req(srv.port, 'POST', '/api/auth/login', { username: '', password: '' });
    check('B3 /api/auth/login refuse des identifiants vides (400/401/409)',
      [400, 401, 409].indexOf(empty.status) !== -1 && !(empty.body && empty.body.token), 'status=' + empty.status);

    const emptyAdmin = await req(srv.port, 'POST', '/login', { username: '', password: '' });
    check('B4 /login refuse des identifiants vides (400)',
      emptyAdmin.status === 400 && !(emptyAdmin.body && emptyAdmin.body.token), 'status=' + emptyAdmin.status);

    const st = await req(srv.port, 'GET', '/api/auth/status');
    check('B5 l etat annonce une ecoute locale et aucun compte',
      st.body && st.body.listen_host === '127.0.0.1' && st.body.accounts === 0,
      JSON.stringify(st.body || {}).slice(0, 160));

    // Ecoute REELLEMENT locale. On lit la table des sockets du noyau pour le
    // PID du backend (une connexion depuis l'IP reseau ne prouverait rien ici :
    // le bac a sable proxyfie les ports). Repli explicite : la ligne de journal
    // du serveur lui-meme, moins forte, etiquetee comme telle.
    const bound = bindAddressOf(srv.proc.pid, srv.port);
    if (bound) {
      check('B6 le processus n ecoute QUE sur 127.0.0.1 (table du noyau)', bound === '127.0.0.1', 'adresse liee = ' + bound);
    } else {
      const said = /SERVER LISTENING on 127\.0\.0\.1:/.test(srv.out());
      check('B6 (repli) le serveur annonce une ecoute 127.0.0.1', said, srv.out().split('\n').filter((l) => /LISTENING/.test(l)).join(' | ').slice(0, 160));
    }

    // ---- C. aucun compte livre
    const legacy = await req(srv.port, 'POST', '/login', { username: 'admin', password: 'admin123' });
    check('C1 admin/admin123 ne connecte pas (401)', legacy.status === 401 && !(legacy.body && legacy.body.token),
      'status=' + legacy.status + ' ' + JSON.stringify(legacy.body || {}).slice(0, 120));

    const legacy2 = await req(srv.port, 'POST', '/api/auth/login', { username: 'admin', password: 'admin123' });
    check('C2 l ancien couple est refuse sur les deux routes de connexion',
      [401, 409].indexOf(legacy2.status) !== -1 && !(legacy2.body && legacy2.body.token), 'status=' + legacy2.status);

    const source = fs.readFileSync(path.join(BACKEND, 'models', 'user.model.js'), 'utf8');
    check('C3 user.model.js ne cree plus de compte par defaut',
      !/hashSync\('admin123'/.test(source) && !/username: 'admin'/.test(source));

    const adminRoutes = fs.readFileSync(path.join(BACKEND, 'routes', 'admin.routes.js'), 'utf8');
    check('C4 plus de secret JWT code en dur (enterprise-secret)',
      !/const JWT_SECRET = process\.env\.ENTERPRISE_JWT_SECRET\s*\|\|\s*'enterprise-secret'/.test(adminRoutes));

    // Ancien mot de passe publie dans un compte existant -> changement obligatoire.
    const accountsFile = path.join(home, 'backend', 'accounts.json');
    const goodHash = bcrypt.hashSync('MotDePasseH1solide', 10);
    fs.mkdirSync(path.dirname(accountsFile), { recursive: true });
    fs.writeFileSync(accountsFile, JSON.stringify({ users: [
      { username: 'patron', hash: goodHash, role: 'admin' },
      { username: 'ancien', hash: bcrypt.hashSync('admin123', 10), role: 'admin' },
    ] }), { mode: 0o600 });

    const forced = await req(srv.port, 'POST', '/login', { username: 'ancien', password: 'admin123' });
    check('C5 un compte a l ancien mot de passe publie est BLOQUE (403 must_change_password)',
      forced.status === 403 && forced.body && forced.body.code === 'must_change_password',
      'status=' + forced.status + ' ' + JSON.stringify(forced.body || {}).slice(0, 120));

    const changed = await req(srv.port, 'POST', '/change-password',
      { username: 'ancien', oldPassword: 'admin123', newPassword: 'NouveauMdpH1solide' });
    check('C6 le changement de mot de passe est accepte avec l ancien mot de passe',
      changed.status === 200 && changed.body && changed.body.success === true,
      'status=' + changed.status + ' ' + JSON.stringify(changed.body || {}).slice(0, 140));

    const afterLogin = await req(srv.port, 'POST', '/login', { username: 'ancien', password: 'NouveauMdpH1solide' });
    check('C7 apres changement, la connexion donne un jeton',
      afterLogin.status === 200 && !!(afterLogin.body && afterLogin.body.token), 'status=' + afterLogin.status);

    const stillLegacy = await req(srv.port, 'POST', '/login', { username: 'ancien', password: 'admin123' });
    check('C8 l ancien mot de passe ne remarche pas', stillLegacy.status === 401 || stillLegacy.status === 403,
      'status=' + stillLegacy.status);
  } finally {
    srv.stop();
  }

  // ------------------------------------------- B7. mode reseau refuse sans compte
  {
    const emptyHome = fs.mkdtempSync(path.join(os.tmpdir(), 'h1net-'));
    const r = await waitExit({ SUDO_STUDIO_HOME: emptyHome, SUDO_BACKEND_HOST: '0.0.0.0', NODE_ENV: '', SUDO_DEV_NO_AUTH: '' }, 25000);
    check('B7 le mode reseau (0.0.0.0) est REFUSE sans compte administrateur',
      r.code === 2 && /ecoute reseau refusee/.test(r.out),
      'code=' + r.code + ' ' + r.out.split('\n').filter((l) => /reseau|RESEAU/i.test(l)).join(' | ').slice(0, 200));
  }

  // -------------------------------- B8. mode dev : avertissement + acces sans jeton
  {
    const devHome = fs.mkdtempSync(path.join(os.tmpdir(), 'h1dev-'));
    const srv2 = await startBackend({ SUDO_STUDIO_HOME: devHome, SUDO_DEV_NO_AUTH: '1', NODE_ENV: '', SUDO_BACKEND_HOST: '' });
    try {
      const out = srv2.out();
      check('B8a le mode dev affiche un avertissement au demarrage',
        /AUTHENTIFICATION DE DEVELOPPEMENT DESACTIVEE/.test(out), out.split('\n').filter((l) => /DEVELOPPEMENT/.test(l)).join(' | ').slice(0, 160));
      const open = await req(srv2.port, 'GET', '/api/models');
      check('B8b en mode dev explicite, l appel sans jeton passe (controle negatif)',
        open.status !== 401, 'status=' + open.status);
    } finally { srv2.stop(); }
  }

  // ------------------------------------------------------- D. avis signes
  {
    const sig = require(path.join(ROOT, 'sudo-ai-extension', 'src', 'utils', 'advisorySig.js'));
    check('D1 aucune cle publique de production embarquee (import desactive)',
      sig.publicKeyConfigured() === false && !!sig.importDisabledReason());
    const panel = fs.readFileSync(path.join(ROOT, 'sudo-ai-extension', 'src', 'panels', 'SecurityPanel.js'), 'utf8');
    check('D2 le panneau affiche l etat honnete de la base d avis',
      /Mise a jour de la base d avis : non activee \(cle de signature non configuree\)/.test(panel));
    const kg = path.join(ROOT, 'scripts', 'keygen-advisory.ps1');
    const kgTxt = fs.existsSync(kg) ? fs.readFileSync(kg, 'utf8') : '';
    check('D3 scripts/keygen-advisory.ps1 existe (keygen + sign + verify)',
      /'keygen'/.test(kgTxt) && /'sign'/.test(kgTxt) && /'verify'/.test(kgTxt) && /ed25519/i.test(kgTxt));
    check('D4 la cle privee n est jamais ecrite dans le depot', !fs.existsSync(path.join(ROOT, 'advisory-private.pem')));
    const sec = fs.readFileSync(path.join(ROOT, 'SECURITY.md'), 'utf8');
    check('D5 SECURITY.md ne dit plus qu une cle fictive existe',
      !/cle fictive|clé fictive/i.test(sec) && /DESACTIV|non activee|non configurée|non configuree/i.test(sec));
  }

  // ------------------------------------------------ E. sources uniques
  {
    const ed = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'ci', 'sync-editions.js'), '--check'], { encoding: 'utf8' });
    check('E1 les copies editions.json sont identiques a la source', ed.status === 0, (ed.stdout || '').trim().slice(-160));
    const vr = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'ci', 'sync-version.js'), '--check'], { encoding: 'utf8' });
    check('E2 la version produit est identique partout', vr.status === 0, (vr.stdout || '').trim().slice(-160));

    const src = JSON.parse(fs.readFileSync(path.join(ROOT, 'editions.json'), 'utf8'));
    const be = JSON.parse(fs.readFileSync(path.join(BACKEND, 'editions.json'), 'utf8'));
    const ex = JSON.parse(fs.readFileSync(path.join(ROOT, 'sudo-ai-extension', 'src', 'editions.json'), 'utf8'));
    check('E3 backend et extension lisent la MEME table',
      JSON.stringify(src.editions) === JSON.stringify(be.editions) && JSON.stringify(src.editions) === JSON.stringify(ex.editions));

    const beLic = fs.readFileSync(path.join(BACKEND, 'src', 'license', 'license.js'), 'utf8');
    const exLic = fs.readFileSync(path.join(ROOT, 'sudo-ai-extension', 'src', 'license', 'license.js'), 'utf8');
    check('E4 les deux license.js chargent editions.json (plus de table en dur)',
      /editions\.json/.test(beLic) && /editions\.json/.test(exLic) &&
      !/community:\s*\{\s*label:/.test(beLic) && !/community:\s*\{\s*label:/.test(exLic));

    const pkg = JSON.parse(fs.readFileSync(path.join(BACKEND, 'package.json'), 'utf8'));
    check('E5 backend/package.json porte une section pkg avec les assets editions/version',
      !!(pkg.pkg && (pkg.pkg.assets || []).indexOf('editions.json') !== -1 && (pkg.pkg.assets || []).indexOf('version.json') !== -1),
      JSON.stringify(pkg.pkg && pkg.pkg.assets));

    const wf01 = fs.readFileSync(path.join(ROOT, '.github', 'workflows', '01-backend-build.yml'), 'utf8');
    check('E6 le workflow 01 ne reinjecte plus la section pkg', !/Add-Member -NotePropertyName "pkg"/.test(wf01));

    const ver = JSON.parse(fs.readFileSync(path.join(ROOT, 'version.json'), 'utf8'));
    const iss = fs.readFileSync(path.join(ROOT, 'installer.iss'), 'utf8');
    check('E7 installer.iss porte la version de version.json',
      new RegExp('#define MyAppVersion\\s+"' + ver.version.replace(/\./g, '\\.') + '"').test(iss));
    const prodVer = require(path.join(ROOT, 'sudo-ai-extension', 'src', 'productVersion.js'));
    check('E8 l extension expose la version produit generee', prodVer.PRODUCT_VERSION === ver.version,
      prodVer.PRODUCT_VERSION + ' vs ' + ver.version);
  }

  // -------------------------------------------------------------- G. scripts
  {
    check('G1 scripts/README.md existe', fs.existsSync(path.join(ROOT, 'scripts', 'README.md')));
    const archived = ['bisect-p55-toolchoice.js', 'replay-p55-incident.js', 'diagnostic-veille-ram.ps1', 'p66-verify-installed.ps1'];
    let ok = true;
    const detail = [];
    for (const a of archived) {
      const inArchive = fs.existsSync(path.join(ROOT, 'scripts', 'archive', a));
      if (!inArchive) { ok = false; detail.push(a + ' absent de archive/'); continue; }
      const gone = !fs.existsSync(path.join(ROOT, 'scripts', 'ci', a)) && !fs.existsSync(path.join(ROOT, 'scripts', a));
      if (!gone) { ok = false; detail.push(a + ' existe encore hors archive'); }
    }
    check('G2 les quatre scripts archives ont bouge (git mv)', ok, detail.join(' ; '));
    const wf = fs.readdirSync(path.join(ROOT, '.github', 'workflows')).map((f) => fs.readFileSync(path.join(ROOT, '.github', 'workflows', f), 'utf8')).join('\n');
    check('G3 aucun workflow n appelle un script archive',
      archived.every((a) => wf.indexOf(a) === -1));
  }

  console.log('');
  console.log('RESULTAT : ' + pass + ' passed, ' + fails.length + ' failed');
  if (fails.length) {
    for (const f of fails) console.log('  FAIL ' + f);
    process.exit(1);
  }
})().catch((e) => {
  console.log('ERREUR FATALE : ' + (e && e.stack ? e.stack : e));
  process.exit(1);
});
