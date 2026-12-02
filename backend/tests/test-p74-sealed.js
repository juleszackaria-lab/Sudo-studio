#!/usr/bin/env node
/**
 * SUDO STUDIO - P74-16 : mode etanche strict.
 *
 * Prouve, sans acces reseau :
 *   1. mode normal : une destination non locale n'est PAS refusee par le garde
 *      (elle echoue ou traine pour une autre raison : le garde ne l'a pas
 *      bloquee) -> controle negatif indispensable ;
 *   2. mode strict : la meme destination est refusee AVANT toute connexion,
 *      avec le code EBANNED et un message explicite ;
 *   3. la boucle locale reste autorisee en mode strict (127.0.0.1, ::1,
 *      localhost) : le produit continue de fonctionner ;
 *   4. chaque refus incremente le compteur et ecrit une ligne d'audit ;
 *   5. les routes /api/policies lisent et changent l'etat (serveur reel) ;
 *   6. fetch et net.connect sont couverts comme http/https.
 *
 * ASCII only. Duree < 10 s.
 */
'use strict';

const http = require('http');
const https = require('https');
const net = require('net');
const fs = require('fs');
const os = require('os');
const path = require('path');

let pass = 0;
const fails = [];
function check(name, cond, detail) {
  if (cond) { pass += 1; console.log('ok - ' + name); }
  else { fails.push(name + (detail ? ' :: ' + detail : '')); console.log('FAIL ' + name + (detail ? ' :: ' + detail : '')); }
}

const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'p74sealed-'));
const guard = require('../utils/netGuard');
guard._setStateDir(stateDir);
guard.install();

// requete qui ne doit jamais aboutir ; on la detruit apres 250 ms
function attempt(url, mod) {
  return new Promise((resolve) => {
    const m = mod || http;
    let settled = false;
    const done = (o) => { if (!settled) { settled = true; resolve(o); } };
    let req;
    try { req = m.get(url, () => done({ code: 'REPONSE' })); }
    catch (e) { return done({ code: e.code || 'THROW', msg: e.message }); }
    req.on('error', (e) => done({ code: e.code || 'ERR', msg: e.message }));
    setTimeout(() => { try { req.destroy(); } catch (_) {} done({ code: 'PAS_DE_REPONSE', msg: 'detruit' }); }, 250);
  });
}

(async () => {
  const cible = 'http://192.0.2.1:9/sonde';   // TEST-NET-1 : jamais joignable

  // 1. controle negatif : mode normal
  guard.setSealed(false, 'test');
  const normal = await attempt(cible);
  check('1 CONTROLE NEGATIF : en mode normal le garde ne bloque pas',
    normal.code !== 'EBANNED', 'code=' + normal.code);
  check('1b aucun blocage comptabilise en mode normal', guard.status().blocked_count === 0);

  // 2. mode strict : refus immediat
  guard.setSealed(true, 'test');
  const sealed = await attempt(cible);
  check('2 mode strict : la destination non locale est refusee', sealed.code === 'EBANNED', 'code=' + sealed.code);
  check('2b le message explique quoi faire et affirme qu aucune donnee n est sortie',
    /Mode etanche strict/.test(sealed.msg || '') && /Aucune donn[ée]e n a quitt/ .test(sealed.msg || ''),
    (sealed.msg || '').slice(0, 80));
  check('2c le compteur passe a 1', guard.status().blocked_count === 1, String(guard.status().blocked_count));

  // 3. boucle locale autorisee
  const loop = await attempt('http://127.0.0.1:1/x');
  check('3 la boucle locale n est pas bloquee (connexion tentee puis refusee par l OS)',
    loop.code === 'ECONNREFUSED' || loop.code === 'PAS_DE_REPONSE' || loop.code === 'REPONSE', 'code=' + loop.code);
  check('3b 127.0.0.2, localhost et ::1 sont consideres locaux',
    guard.isLoopback('127.0.0.2') && guard.isLoopback('localhost') && guard.isLoopback('::1') &&
    guard.isLoopback('[::1]') && !guard.isLoopback('example.com') && !guard.isLoopback('10.0.0.5'));

  // 4. audit
  const log = path.join(stateDir, 'logs', 'network_audit.log');
  const raw = fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : '';
  check('4 le refus est journalise (audit)', raw.indexOf('NETWORK_BLOCKED') !== -1 && raw.indexOf('192.0.2.1') !== -1);
  check('4b le changement de mode est journalise',
    raw.indexOf('SEALED_MODE_ON') !== -1 && raw.indexOf('SEALED_MODE_OFF') !== -1);

  // 5. fetch et sockets bruts
  const f = await attempt('http://192.0.2.1:9/x', { get: () => { throw new Error('n/a'); } }).catch(() => ({ code: 'ERR' }));
  void f;
  let fetchBlocked = false;
  try { await global.fetch('http://192.0.2.1:9/'); } catch (e) { fetchBlocked = (e.code === 'EBANNED' || e.sealed === true); }
  check('5 fetch est couvert par le mode strict', fetchBlocked);
  const sockBlocked = await new Promise((r) => {
    const s = net.connect({ host: '192.0.2.1', port: 9 });
    s.on('error', (e) => r(e.sealed === true || e.code === 'EBANNED'));
    setTimeout(() => { try { s.destroy(); } catch (_) {} r(false); }, 300);
  });
  check('5b net.connect (socket brut) est couvert', sockBlocked);

  // 6. routes HTTP reelles
  guard.setSealed(false, 'test');
  process.env.SUDO_STUDIO_HOME = stateDir;
  const express = require('express');
  const app = express();
  app.use(express.json());
  app.use('/', require('../routes/policies.routes'));
  const srv = app.listen(0);
  const port = srv.address().port;
  const get = (p) => new Promise((res, rej) => {
    http.get('http://127.0.0.1:' + port + p, (r) => {
      let b = '';
      r.on('data', (c) => (b += c));
      r.on('end', () => { try { res(JSON.parse(b)); } catch (e) { rej(e); } });
    }).on('error', rej);
  });
  const post = (p, body) => new Promise((res, rej) => {
    const data = JSON.stringify(body);
    const req = http.request({ host: '127.0.0.1', port, path: p, method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } }, (r) => {
      let b = '';
      r.on('data', (c) => (b += c));
      r.on('end', () => { try { res({ status: r.statusCode, body: JSON.parse(b) }); } catch (e) { rej(e); } });
    });
    req.on('error', rej);
    req.end(data);
  });

  const st0 = await get('/api/policies/status');
  check('6 GET /api/policies/status repond avec le compteur', typeof st0.blocked_count === 'number' && !!st0.scope);
  const on = await post('/api/policies', { sealed_mode: true, reason: 'test' });
  check('6b POST /api/policies active le mode strict', on.status === 200 && on.body.sealed_mode === true);
  const onFile = JSON.parse(fs.readFileSync(path.join(stateDir, 'sealed_mode.json'), 'utf8'));
  check('6c l etat est persiste sur disque (survit au redemarrage)', onFile.sealed_mode === true);
  const bad = await post('/api/policies', { sealed_mode: 'oui' });
  check('6d une valeur non booleenne est refusee (400)', bad.status === 400);
  const aud = await get('/api/policies/audit');
  check('6e /api/policies/audit renvoie les evenements', Array.isArray(aud.events) && aud.events.length > 0, 'n=' + (aud.events || []).length);
  const off = await post('/api/policies', { sealed_mode: false });
  check('6f POST /api/policies desactive le mode strict', off.body.sealed_mode === false);

  srv.close();
  console.log('');
  console.log('P74 mode etanche : ' + pass + ' checks passed, ' + fails.length + ' failed');
  for (const f2 of fails) console.log('  FAIL ' + f2);
  process.exit(fails.length ? 1 : 0);
})();
