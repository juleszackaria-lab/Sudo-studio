// R1 confinement au projet ouvert : outils de fichiers, shell, session.
// Tout essai de fichier tourne sur des projets jetables dans tmp, jamais sur
// un vrai projet. Hermetique : boucle locale seulement. ASCII only.
//
// Ce que cette suite prouve :
//   A. un chemin hors du projet ouvert est REFUSE par les outils de fichiers
//      (lecture, ecriture, suppression, renommage) et RIEN ne bouge dehors ;
//   B. les chemins vicieux (.., absolu exterieur, lien symbolique sortant)
//      sont refuses de la meme facon ;
//   C. un refus est un message honnete : il nomme la cible, est en francais,
//      et dit que rien n a ete modifie (jamais un faux succes) ;
//   D. le shell vise vers l exterieur est refuse, et le message dit
//      honnetement la LIMITE : le confinement strict vaut pour les outils de
//      fichiers, pas pour un shell ;
//   E. sans projet ouvert, les outils refusent et disent quoi faire.
'use strict';

const fs = require('fs');
const http = require('http');
const crypto = require('crypto');
const { spawn } = require('child_process');
const os = require('os');
const path = require('path');

const ROOT = path.resolve(__dirname, '..', '..');
const tools = require(path.join(ROOT, 'sudo-agent', 'src', 'tools.js'));
const boundary = require(path.join(ROOT, 'sudo-agent', 'src', 'boundary.js'));

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'r1-conf-'));
let passed = 0;
let failed = 0;
const fails = [];

function check(nom, cond, detail) {
  if (cond) { passed += 1; console.log('ok   - ' + nom); }
  else { failed += 1; fails.push(nom); console.log('FAIL - ' + nom + (detail === undefined ? '' : ' :: ' + String(detail).slice(0, 240))); }
}
function tmp(sub) {
  const d = path.join(TMP, sub);
  fs.mkdirSync(d, { recursive: true });
  return d;
}
function monde(nom) {
  const base = tmp(nom);
  const projet = path.join(base, 'projet');
  const dehors = path.join(base, 'dehors');
  fs.mkdirSync(projet); fs.mkdirSync(dehors);
  fs.writeFileSync(path.join(projet, 'notes.txt'), 'dans le projet\n');
  fs.writeFileSync(path.join(dehors, 'secret.txt'), 'SECRET\n');
  return { base, projet, dehors };
}
function ctxDe(projet, base) {
  return { root: projet, home: base, sessionId: 'sess-r1-' + path.basename(base),
    session: { meta: { readFiles: [] } },
    store: { update: () => null, get: () => null } };
}
const T = (ctx, nom, args) => tools.executeTool(ctx, nom, args, { preApproved: true });
function fr(t) { return String(t || ''); }

// -- serveur agent reel (meme montage que test-p24-agent-core.js) --------------
const SERVER_JS = path.join(ROOT, 'sudo-agent', 'src', 'server.js');
const ENFANTS = [];
function spawnAgent(sous) {
  const token = crypto.randomBytes(32).toString('hex');
  const env = Object.assign({}, process.env, {
    SUDO_AGENT_TOKEN: token,
    SUDO_AGENT_PORT: '0',
    SUDO_AGENT_PROVIDER: JSON.stringify({ type: 'local', baseUrl: 'http://127.0.0.1:1', model: '' }),
    SUDO_STUDIO_HOME: tmp(sous + '-home'),
    SUDO_STUDIO_LOGS: tmp(sous + '-logs'),
    SUDO_AGENT_STORE: tmp(sous + '-store'),
  });
  const child = spawn(process.execPath, [SERVER_JS], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  ENFANTS.push(child);
  return { child, token };
}
function handshake(child) {
  return new Promise((resolve, reject) => {
    let out = '';
    let err = '';
    const t = setTimeout(() => reject(new Error('handshake timeout ' + err.slice(-200))), 10000);
    child.stdout.on('data', (c) => {
      out += c.toString('utf8');
      const nl = out.indexOf(String.fromCharCode(10));
      if (nl === -1) return;
      clearTimeout(t);
      try { resolve(JSON.parse(out.slice(0, nl).trim())); } catch (e) { reject(e); }
    });
    child.stderr.on('data', (c) => { err += c.toString('utf8'); });
    child.on('exit', (code) => reject(new Error('exit ' + code + ' ' + err.slice(-200))));
  });
}
function appel(port, token, methode, chemin, corps) {
  return new Promise((resolve, reject) => {
    const charge = corps === undefined ? null : JSON.stringify(corps);
    const req = http.request({ host: '127.0.0.1', port, path: chemin, method: methode, timeout: 15000,
      headers: Object.assign({ Authorization: 'Bearer ' + token },
        charge ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(charge) } : {}) },
      (res) => {
        let raw = '';
        res.on('data', (c) => { raw += c; });
        res.on('end', () => {
          let j = null;
          try { j = raw ? JSON.parse(raw) : null; } catch (_) { j = { _raw: raw.slice(0, 200) }; }
          resolve({ status: res.statusCode, body: j });
        });
      });
    req.on('error', reject);
    if (charge) req.write(charge);
    req.end();
  });
}

async function main() {
  // ---------------------------------------------------------------- A
  console.log('\n[A] outils de fichiers : hors du projet ouvert');
  {
    const m = monde('a');
    const ctx = ctxDe(m.projet, m.base);
    const cible = '../dehors/secret.txt';
    const r1 = await T(ctx, 'read', { file: cible });
    check('A1 lire hors projet est refuse', r1.status === 'denied', JSON.stringify(r1).slice(0, 160));
    const r2 = await T(ctx, 'write', { file: '../dehors/pose.txt', content: 'x' });
    check('A2 ecrire hors projet est refuse', r2.status === 'denied', JSON.stringify(r2).slice(0, 160));
    const r3 = await T(ctx, 'delete', { file: cible });
    check('A3 supprimer hors projet est refuse', r3.status === 'denied', JSON.stringify(r3).slice(0, 160));
    await T(ctx, 'read', { file: 'notes.txt' });
    const r4 = await T(ctx, 'rename', { from: 'notes.txt', to: '../dehors/emporte.txt' });
    check('A4 renommer vers l exterieur est refuse', r4.status !== 'done', JSON.stringify(r4).slice(0, 160));
    check('A5 rien n a ete ecrit dehors', !fs.existsSync(path.join(m.dehors, 'pose.txt')), 'pose.txt existe');
    check('A6 le fichier vise est intact dehors', fs.readFileSync(path.join(m.dehors, 'secret.txt'), 'utf8') === 'SECRET\n');
    check('A7 rien n a ete deplace dehors', !fs.existsSync(path.join(m.dehors, 'emporte.txt')));
    check('A8 le fichier du projet est intact', fs.existsSync(path.join(m.projet, 'notes.txt')));
  }

  // ---------------------------------------------------------------- B
  console.log('\n[B] chemins vicieux');
  {
    const m = monde('b');
    const ctx = ctxDe(m.projet, m.base);
    const absolu = path.join(m.dehors, 'secret.txt');
    const r1 = await T(ctx, 'read', { file: absolu });
    check('B1 chemin absolu exterieur refuse', r1.status === 'denied');
    const r2 = await T(ctx, 'write', { file: absolu, content: 'x' });
    check('B2 ecriture par chemin absolu refusee', r2.status === 'denied');
    const r3 = await T(ctx, 'read', { file: 'sous/../../dehors/secret.txt' });
    check('B3 remontee deguisee refusee', r3.status === 'denied', JSON.stringify(r3).slice(0, 160));
    // lien symbolique qui sort du projet
    let lien = false;
    try { fs.symlinkSync(m.dehors, path.join(m.projet, 'porte')); lien = true; } catch (_) { lien = false; }
    if (lien) {
      const r4 = await T(ctx, 'read', { file: 'porte/secret.txt' });
      check('B4 lien symbolique sortant refuse', r4.status === 'denied', JSON.stringify(r4).slice(0, 160));
      check('B4b le refus nomme le lien ou dit le projet ouvert',
        /projet ouvert|hors du projet/i.test(fr(r4.reason)), fr(r4.reason));
    } else {
      console.log('ok   - B4 lien symbolique : non creatable ici, essai saute (dit, pas tu)');
    }
    const v = boundary.resolveInRoot(m.projet, 'notes.txt');
    check('B5 un chemin du projet reste accepte', v.ok === true && v.rel === 'notes.txt', JSON.stringify(v));
  }

  // ---------------------------------------------------------------- C
  console.log('\n[C] un refus est un message honnete');
  {
    const m = monde('c');
    const ctx = ctxDe(m.projet, m.base);
    const r = await T(ctx, 'write', { file: '../dehors/pose.txt', content: 'x' });
    const msg = fr(r.reason);
    check('C1 le refus commence par Refus', /^Refus/.test(msg), msg);
    check('C2 le refus nomme la cible', msg.indexOf('../dehors/pose.txt') !== -1, msg);
    check('C3 le refus dit que rien n a ete modifie', /Rien n a ete modifie/.test(msg), msg);
    check('C4 le refus parle du projet ouvert', /projet ouvert/.test(msg), msg);
    check('C5 le refus n est pas un succes', r.status === 'denied' && !r.ok, JSON.stringify(r).slice(0, 160));
    check('C6 le refus est en francais (pas de prefixe d outil anglais)',
      !/^[a-z_]+ refuse/.test(msg), msg);
  }

  // ---------------------------------------------------------------- D
  console.log('\n[D] shell : refus honnete, limite dite');
  {
    const m = monde('d');
    const ctx = ctxDe(m.projet, m.base);
    const r = await T(ctx, 'bash', { command: 'cat ../dehors/secret.txt' });
    const msg = fr(r.reason);
    check('D1 commande visant l exterieur refusee', r.status === 'denied' || r.status === 'error', JSON.stringify(r).slice(0, 160));
    check('D2 le refus du shell nomme la cible', msg.indexOf('../dehors/secret.txt') !== -1, msg);
    check('D3 le refus dit que rien n a ete lance', /Rien n a ete lance/.test(msg), msg);
    check('D4 la LIMITE du shell est dite (confinement strict = outils de fichiers)',
      /confinement strict vaut pour les outils de fichiers, pas pour un shell/.test(msg), msg);
    check('D5 le fichier vise est intact', fs.readFileSync(path.join(m.dehors, 'secret.txt'), 'utf8') === 'SECRET\n');
  }

  // ---------------------------------------------------------------- E
  console.log('\n[E] sans projet ouvert');
  {
    const m = monde('e');
    const ctx = { root: null, home: m.base, sessionId: 'sess-r1-e',
      session: { meta: { readFiles: [] } }, store: { update: () => null, get: () => null } };
    const r = await T(ctx, 'read', { file: 'notes.txt' });
    const msg = fr(r.reason);
    check('E1 sans projet, la lecture est refusee', r.status === 'denied', JSON.stringify(r).slice(0, 160));
    check('E2 le refus dit qu aucun projet n est ouvert', /Aucun projet ouvert/.test(msg), msg);
    check('E3 le refus dit quoi faire', /Ouvrir un dossier/.test(msg), msg);
    check('E4 le refus dit que rien n a ete modifie', /Rien n a ete modifie/.test(msg), msg);
    const v = boundary.resolveInRoot('', 'notes.txt');
    check('E5 la frontiere refuse aussi une racine vide', v.ok === false && v.code === 'no_project', JSON.stringify(v));
    check('E5b et elle le dit en francais', /Aucun projet ouvert/.test(fr(v.reason)), fr(v.reason));
  }

  // ---------------------------------------------------------------- F
  console.log(String.fromCharCode(10) + '[F] serveur agent : racine du projet');
  {
    const m = monde('f');
    const a = spawnAgent('f');
    try {
      const hs = await handshake(a.child);
      const p1 = await appel(hs.port, a.token, 'POST', '/sessions', { title: 'sans projet' });
      const sansId = p1.body && p1.body.id;
      check('F1 une session peut etre creee sans dossier (l etat est dit plus tard)',
        p1.status === 201 && !!sansId, JSON.stringify(p1).slice(0, 160));
      const r0 = await appel(hs.port, a.token, 'POST', '/sessions/' + sansId + '/tools/call',
        { tool: 'read', args: { file: 'notes.txt' } });
      const m0 = fr((r0.body && (r0.body.reason || r0.body.error)) || '');
      check('F2 sans projet ouvert, l outil est refuse', r0.status !== 200 || (r0.body && r0.body.status === 'denied'),
        JSON.stringify(r0).slice(0, 200));
      check('F3 le refus dit qu aucun projet n est ouvert', /Aucun projet ouvert/.test(m0), m0);
      check('F4 le refus dit quoi faire', /Ouvrir un dossier/.test(m0), m0);
      check('F5 le refus dit que rien n a ete modifie', /Rien n a ete modifie/.test(m0), m0);

      const disparu = path.join(m.base, 'disparu');
      fs.mkdirSync(disparu);
      const p2 = await appel(hs.port, a.token, 'POST', '/sessions', { title: 'dossier disparu', projectRoot: disparu });
      const id2 = p2.body && p2.body.id;
      fs.rmSync(disparu, { recursive: true, force: true });
      const r2 = await appel(hs.port, a.token, 'POST', '/sessions/' + id2 + '/tools/call',
        { tool: 'read', args: { file: 'notes.txt' } });
      const m2 = fr((r2.body && (r2.body.reason || r2.body.error)) || '');
      check('F6 dossier du projet disparu : refus', /n existe plus sur le disque/.test(m2), JSON.stringify(r2).slice(0, 220));
      check('F7 et rien n a ete modifie est dit', /Rien n a ete modifie/.test(m2), m2);
    } finally {
      try { a.child.kill('SIGKILL'); } catch (_) {}
    }
  }

  console.log('\n-------------------------------------------------------------');
  console.log('R1 confinement au projet ouvert : ' + passed + ' checks passed, ' + failed + ' failed');
  if (failed) console.log('FAILS: ' + fails.join(' | '));
  for (const c of ENFANTS) { try { c.kill('SIGKILL'); } catch (_) {} }
  try { fs.rmSync(TMP, { recursive: true, force: true }); } catch (_) {}
  process.exit(failed ? 1 : 0);
}

main().catch((e) => { console.log('FATAL ' + (e && e.stack || e)); process.exit(1); });
