#!/usr/bin/env node
/**
 * P72-4 : REPRODUCTION de L3, par le chemin du PRODUIT.
 *
 * L3 (observe dans l'installe du 28/11) : "tour termine en 2 s, pas de
 * 'turn start', await_choice affiche brut a l'ecran".
 *
 * Ce script ne prouve rien a lui seul : il REPRODUIT et imprime les faits
 * (duree, evenements, lignes de journal, texte affiche, etat des todos).
 *
 *   node scripts/ci/repro-l3.js
 */
'use strict';
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const { AgentServer } = require(path.join(ROOT, 'sudo-ai-extension', 'src', 'agent', 'AgentServer.js'));
const SERVER_JS = path.join(ROOT, 'sudo-agent', 'src', 'server.js');
const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p + '-'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

delete process.env.SUDO_P70_FASTPATH; // environnement du produit

(async () => {
  // Le modele scripte : il fait la 1re etape de la consigne, declare termine.
  const script = [
    { content: '', tool_calls: [{ id: 'c1', type: 'function',
      function: { name: 'write', arguments: JSON.stringify({ file: 'k.txt', content: 'K\n' }) } }] },
    { content: '', tool_calls: [{ id: 'c2', type: 'function', function: { name: 'done', arguments: '{}' } }] },
    { content: 'fini.', tool_calls: [] },
  ];
  let n = 0;
  const stub = http.createServer((req, res) => {
    if (req.method === 'GET' && req.url === '/v1/models') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ data: [{ id: 'scripted-l3' }] }));
      return;
    }
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      const step = script[Math.min(n, script.length - 1)];
      n += 1;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { content: step.content, tool_calls: step.tool_calls } }] }));
    });
  });
  await new Promise((r) => stub.listen(0, '127.0.0.1', r));

  const proj = tmp('l3-proj');
  const home = tmp('l3-home');
  const logsDir = path.join(home, 'logs');
  const srv = new AgentServer({
    provider: { type: 'local', baseUrl: 'http://127.0.0.1:' + stub.address().port, model: 'scripted-l3' },
    serverPath: SERVER_JS, nodePath: process.execPath, useNode: true,
    home, storeDir: path.join(home, 'store'), logsDir, handshakeTimeoutMs: 30000,
  });
  const api = (m, p, b) => new Promise((res, rej) => {
    const pl = b === undefined ? null : JSON.stringify(b);
    const rq = http.request({ host: '127.0.0.1', port: srv.port, path: p, method: m,
      headers: Object.assign({ Authorization: 'Bearer ' + srv.token },
        pl ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(pl) } : {}) },
    (r) => { let raw = ''; r.on('data', (c) => { raw += c; }); r.on('end', () => {
      let j = null; try { j = JSON.parse(raw); } catch (_) { j = raw; } res({ s: r.statusCode, b: j }); }); });
    rq.on('error', rej); if (pl) rq.write(pl); rq.end();
  });

  try {
    await srv.start();
    const s = await api('POST', '/sessions', { title: 'l3', projectRoot: proj });
    const sid = s.b.id;

    // 1) consigne en DEUX etapes ; le modele n'en fait qu'une.
    const ev1 = [];
    await srv.stream('/sessions/' + sid + '/messages',
      { prompt: '1. ecris bonjour dans k.txt ; 2. ecris salut dans n.txt' }, (e, d) => ev1.push([e, d]), { timeoutMs: 60000 });
    const st1 = await api('GET', '/sessions/' + sid);
    const todos1 = ((st1.b && st1.b.meta && st1.b.meta.todos) || []);
    console.log('ETAPE 1 : statut=' + (ev1.filter((x) => x[0] === 'turn.done').pop() || [])[1] &&
      JSON.stringify((ev1.filter((x) => x[0] === 'turn.done').pop() || [])[1]).slice(0, 160));
    console.log('ETAPE 1 : todos ouverts=' + todos1.filter((t) => !t.done && t.status !== 'abandoned').length);

    // 2) NOUVEAU message alors qu'une tache est inachevee -> L3 ?
    const journalAvant = fs.readFileSync(path.join(logsDir, 'agent.log'), 'utf8').split('\n').length;
    const t0 = Date.now();
    const ev2 = [];
    const out2 = await srv.stream('/sessions/' + sid + '/messages',
      { prompt: 'ecris salut dans n.txt' }, (e, d) => ev2.push([e, d]), { timeoutMs: 60000 });
    const duree = Date.now() - t0;
    const journal = fs.readFileSync(path.join(logsDir, 'agent.log'), 'utf8').split('\n');
    const nouvelles = journal.slice(journalAvant);
    const texteAffiche = String((ev2.filter((x) => x[0] === 'message.done').pop() || [])[1] &&
      (ev2.filter((x) => x[0] === 'message.done').pop() || [])[1].text);

    console.log('\n--- MESURES (2e message) ---');
    console.log('duree            : ' + duree + ' ms');
    console.log('turn.done        : ' + JSON.stringify(out2).slice(0, 220));
    console.log('turn.start emis  : ' + (ev2.some((x) => x[0] === 'turn.start') ? 'oui' : 'NON'));
    console.log('ligne "turn start" au journal : ' +
      (nouvelles.some((l) => l.indexOf('turn start') !== -1) ? 'oui' : 'NON'));
    console.log('appels modele    : ' + (nouvelles.filter((l) => l.indexOf('appel modele') !== -1).length));
    console.log('fichiers crees   : ' + fs.readdirSync(proj).join(','));
    console.log('texte affiche    : ' + texteAffiche.replace(/\s+/g, ' ').slice(0, 200));
    const st2 = await api('GET', '/sessions/' + sid);
    const meta = (st2.b && st2.b.meta) || {};
    console.log('pendingChoice    : ' + JSON.stringify(meta.pendingChoice || null).slice(0, 200));
    console.log('\n--- 3e message : REPRENDRE (le message stocke doit s executer) ---');
    const ev3 = [];
    await srv.stream('/sessions/' + sid + '/messages', { prompt: 'REPRENDRE' }, (e, d) => ev3.push([e, d]), { timeoutMs: 60000 });
    console.log('fichiers apres REPRENDRE : ' + fs.readdirSync(proj).join(','));
    console.log('turn.done : ' + JSON.stringify(ev3.filter((x) => x[0] === 'turn.done').pop()).slice(0, 200));
  } finally {
    try { srv.stop(); } catch (_) {}
    stub.close();
  }
})().catch((e) => { console.log('FAIL ' + String((e && e.stack) || e).slice(0, 400)); process.exit(1); });
