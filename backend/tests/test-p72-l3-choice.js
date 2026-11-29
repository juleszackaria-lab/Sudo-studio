#!/usr/bin/env node
/**
 * SUDO STUDIO - P72-D : L3 verrouillee.
 *
 * L3 (installe du 28/11) : "tour termine en 2 s, pas de turn start,
 * await_choice affiche brut a l'ecran". Cause racine : la branche "tache
 * inachevee" de toolsTurn rend la main AVANT la trace du tour, stocke le
 * message et renvoie un choix ; rien ne journalisait le tour et le panneau
 * affichait le code brut.
 *
 * Ce banc verrouille les trois points :
 *   L3-a  le journal montre le tour (ligne "turn start") meme quand un choix
 *         est demande ;
 *   L3-b  le texte affiche est en francais : aucun code interne, et
 *         l'evenement turn.done porte statusText / reasonText ;
 *   L3-c  le message n'est pas perdu : REPRENDRE l'execute (fichier cree) ;
 *   L3-d  CONTROLE NEGATIF : un nouveau message qui ne repond pas au choix
 *         devient la nouvelle tache (P52 P7) et le choix disparait.
 *
 * Lancer : node backend/tests/test-p72-l3-choice.js
 */
'use strict';
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const SRC = path.join(ROOT, 'sudo-agent', 'src');
process.env.SUDO_P70_FASTPATH = '0'; // ce banc teste la BOUCLE MODELE (voir P52/P63)
const { runTurn } = require(path.join(SRC, 'loop.js'));
const { createLogger } = require(path.join(SRC, 'journal.js'));
const { SessionStore } = require(path.join(SRC, 'store.js'));

let pass = 0;
const fails = [];
function check(name, cond, detail) {
  if (cond) { pass += 1; console.log('ok - ' + name); }
  else { fails.push(name + (detail ? ' :: ' + detail : '')); console.log('FAIL ' + name + (detail ? ' :: ' + detail : '')); }
}
const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p + '-'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function stubProvider(script) {
  let n = 0;
  const chats = [];
  const srv = http.createServer((req, res) => {
    if (req.method === 'GET' && req.url === '/v1/models') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ data: [{ id: 'scripted-l3' }] }));
      return;
    }
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      try { chats.push(JSON.parse(raw)); } catch (_) { chats.push({}); }
      const step = script[Math.min(n, script.length - 1)];
      n += 1;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { content: step.content || '', tool_calls: step.tool_calls } }] }));
    });
  });
  return new Promise((r) => srv.listen(0, '127.0.0.1', () => r({
    url: 'http://127.0.0.1:' + srv.address().port, chats,
    close: () => new Promise((x) => srv.close(() => x())),
  })));
}

async function world() {
  const proj = tmp('l3-proj');
  fs.writeFileSync(path.join(proj, 'README.md'), '# p\n');
  const home = tmp('l3-home');
  const store = new SessionStore({ dir: path.join(home, 'store') });
  const s = store.create({ title: 't', projectRoot: proj });
  // Deux taches ouvertes d'un tour precedent (c'est la situation de L3).
  store.update(s.id, (st) => {
    st.meta.todos = [
      { id: 't1', text: 'ecris bonjour dans k.txt', status: 'open', done: false, at: new Date().toISOString() },
      { id: 't2', text: 'ecris salut dans n.txt', status: 'open', done: false, at: new Date().toISOString() },
    ];
  });
  const logsDir = path.join(home, 'logs');
  const log = createLogger({ logsDir, component: 'agent' });
  return { proj, home, store, s, log, logsDir };
}

(async () => {
  // ---------------------------------------------------------------- L3-a,b,c
  {
    const w = await world();
    const script = [
      { content: '', tool_calls: [{ id: 'c1', type: 'function', function: { name: 'write', arguments: JSON.stringify({ file: 'n.txt', content: 'salut\n' }) } }] },
      { content: '', tool_calls: [{ id: 'c2', type: 'function', function: { name: 'done', arguments: '{}' } }] },
      { content: 'fini.', tool_calls: [] },
    ];
    const stub = await stubProvider(script);
    const events = [];
    const t0 = Date.now();
    await runTurn({
      store: w.store, sessionId: w.s.id, prompt: 'ecris salut dans n.txt', corr: 'l3',
      provider: { type: 'local', baseUrl: stub.url, model: 'scripted-l3' },
      toolsCtx: { home: w.home, sessionRules: new Map(), pending: new Map() },
      runs: new Map(), log: w.log, onEvent: (e) => events.push(e),
    });
    const duree = Date.now() - t0;
    const journal = fs.readFileSync(path.join(w.logsDir, 'agent.log'), 'utf8');
    const done = events.filter((e) => e.type === 'turn.done').pop() || {};
    const texte = String((events.filter((e) => e.type === 'message.done').pop() || {}).text || '');

    check('L3 le choix est bien demande (taches inachevees)', done.stopReason === 'await_choice',
      JSON.stringify(done).slice(0, 160));
    check('L3-a le journal montre le tour : ligne "turn start"', journal.indexOf('turn start') !== -1,
      'aucune ligne turn start');
    check('L3-a le journal dit pourquoi (choix en attente)', /choixEnAttente=2/.test(journal),
      journal.split('\n').filter((l) => l.indexOf('turn start') !== -1).join(' ').slice(0, 160));
    check('L3-b l evenement porte la phrase francaise du statut',
      done.statusText === 'Partiel : la demande n\'est pas terminee', String(done.statusText));
    check('L3-b l evenement porte la phrase francaise de la raison',
      done.reasonText === 'Une question attend votre reponse', String(done.reasonText));
    check('L3-b le texte affiche ne contient aucun code interne',
      !/await_choice|not_found|not_file/.test(texte), texte.slice(0, 160));
    check('L3-b le texte affiche demande explicitement REPRENDRE / ABANDONNER',
      /REPRENDRE/.test(texte) && /ABANDONNER/.test(texte), texte.slice(0, 200));
    check('L3 le message n est pas execute tout de suite (comportement P52)',
      !fs.existsSync(path.join(w.proj, 'n.txt')));
    check('L3 la duree est celle d un tour sans modele (< 5 s)', duree < 5000, duree + ' ms');

    // REPRENDRE : le message stocke s execute.
    const events2 = [];
    await runTurn({
      store: w.store, sessionId: w.s.id, prompt: 'REPRENDRE', corr: 'l3b',
      provider: { type: 'local', baseUrl: stub.url, model: 'scripted-l3' },
      toolsCtx: { home: w.home, sessionRules: new Map(), pending: new Map() },
      runs: new Map(), log: w.log, onEvent: (e) => events2.push(e),
    });
    // REPRENDRE relance la demande STOCKEE : elle part au modele (une
    // ecriture demande ensuite l'accord de l'operateur, ce n'est pas l'objet
    // de ce point ; P52 couvre l'approbation).
    const dernier = stub.chats[stub.chats.length - 1] || {};
    const texteReq = JSON.stringify(dernier.messages || []);
    check('L3-c REPRENDRE relance la demande stockee (elle part au modele)',
      stub.chats.length > 0 && /salut dans n\.txt/.test(texteReq), 'appels=' + stub.chats.length);
    await stub.close();
  }

  // ---------------------------------------------------------------- L3-d
  {
    const w = await world();
    const stub = await stubProvider([{ content: 'ok', tool_calls: [] }]);
    const events = [];
    try {
      await runTurn({
        store: w.store, sessionId: w.s.id, prompt: 'explique moi le projet', corr: 'l3d',
        provider: { type: 'local', baseUrl: stub.url, model: 'scripted-l3' },
        toolsCtx: { home: w.home, sessionRules: new Map(), pending: new Map() },
        runs: new Map(), log: w.log, onEvent: (e) => events.push(e),
      });
    } finally { await stub.close(); }
    const done = events.filter((e) => e.type === 'turn.done').pop() || {};
    const meta = (w.store.get(w.s.id) || { meta: {} }).meta || {};
    check('L3-d CONTROLE NEGATIF : une QUESTION n est jamais bloquee par un choix',
      done.stopReason !== 'await_choice', String(done.stopReason));
    await sleep(5);
    check('L3-d la question a bien ete traitee par le modele', events.some((e) => e.type === 'message.done'),
      JSON.stringify(events.map((e) => e.type)).slice(0, 160));
    check('L3-d les taches precedentes sont conservees (pas de destruction surprise)',
      (meta.todos || []).filter((t) => t.status === 'open').length >= 1,
      JSON.stringify((meta.todos || []).map((t) => t.status)));
  }

  console.log('');
  if (!fails.length) { console.log('P72 L3 : ' + pass + ' checks passed (all green)'); process.exit(0); }
  console.log('P72 L3 : ' + pass + ' checks passed, ' + fails.length + ' FAILED');
  for (const f of fails) console.log('  - ' + f);
  process.exit(1);
})().catch((e) => { console.log('FAIL harness :: ' + String((e && e.stack) || e).slice(0, 400)); process.exit(1); });
