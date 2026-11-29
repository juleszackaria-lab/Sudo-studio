#!/usr/bin/env node
/**
 * SUDO STUDIO - P72-C14 : le plafond de capacite ne retire JAMAIS un outil que
 * le routeur vient de choisir.
 *
 * Preuve : un tour reel est joue avec un FOURNISSEUR FICTIF (moteur seul) et un
 * profil de capacite ADMIN qui plafonne a 3 outils. Le routeur choisit les
 * outils du domaine "devops" : ces outils doivent survivre au plafond, et les
 * outils de service (reply/done) doivent rester.
 *
 * CONTROLE NEGATIF : sans la restauration, capabilities.limitTools() enleve
 * bien ces outils (< plafond) : on le verifie directement sur la meme liste.
 *
 * Lancer : node backend/tests/test-p72-ceiling.js
 */
'use strict';
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const SRC = path.join(ROOT, 'sudo-agent', 'src');
const { runTurn } = require(path.join(SRC, 'loop.js'));
const { createLogger } = require(path.join(SRC, 'journal.js'));
const { SessionStore } = require(path.join(SRC, 'store.js'));
const capabilities = require(path.join(SRC, 'capabilities.js'));
const router = require(path.join(SRC, 'router.js'));

let pass = 0;
const fails = [];
function check(name, cond, detail) {
  if (cond) { pass += 1; console.log('ok - ' + name); }
  else { fails.push(name + (detail ? ' :: ' + detail : '')); console.log('FAIL ' + name + (detail ? ' :: ' + detail : '')); }
}
function tmp(p) { return fs.mkdtempSync(path.join(os.tmpdir(), p + '-')); }

function fakeProvider() {
  const chats = [];
  const srv = http.createServer((req, res) => {
    const u = new URL(req.url || '/', 'http://x');
    if (req.method === 'GET' && u.pathname === '/v1/models') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ object: 'list', data: [{ id: 'mock-model', n_ctx: 8192 }] }));
      return;
    }
    if (req.method === 'POST' && u.pathname === '/v1/chat/completions') {
      let raw = '';
      req.on('data', (c) => { raw += c; });
      req.on('end', () => {
        try { chats.push(JSON.parse(raw)); } catch (_) { chats.push({}); }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ choices: [{ message: { content: 'rien a faire' } }] }));
      });
      return;
    }
    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end('{}');
  });
  return new Promise((resolve) => {
    srv.listen(0, '127.0.0.1', () => resolve({
      port: srv.address().port, chats,
      close: () => new Promise((r) => srv.close(() => r())),
    }));
  });
}

function surfaceLine(journal) {
  const lines = journal.split('\n').filter((l) => l.indexOf('outils exposes au modele') !== -1);
  if (!lines.length) return null;
  const l = lines[lines.length - 1];
  const count = (l.match(/count=(\d+)/) || [])[1];
  const noms = String((l.match(/noms=([^ ]*)/) || [])[1] || '').split(',').filter(Boolean);
  return { line: l, count: Number(count), noms };
}

(async () => {
  const proj = tmp('p72-c14-proj');
  fs.writeFileSync(path.join(proj, 'README.md'), '# projet\n');
  const home = tmp('p72-c14-home');
  // Profil ADMIN : le plafond descend a 3 outils pour ce modele.
  fs.writeFileSync(path.join(home, 'capability-profiles.json'), JSON.stringify({
    schema: 'sudo-capability-profiles/1',
    models: { 'mock-model': { toolsMax: 3 } },
  }, null, 1));
  const store = new SessionStore({ dir: path.join(home, 'store') });
  const s = store.create({ title: 't', projectRoot: proj });
  const logsDir = path.join(home, 'logs');
  const log = createLogger({ logsDir, component: 'agent' });
  const mock = await fakeProvider();
  let journal = '';
  try {
    await runTurn({
      store, sessionId: s.id, corr: 'p72-c14',
      prompt: 'regarde le docker compose du projet',
      provider: { type: 'local', baseUrl: 'http://127.0.0.1:' + mock.port, model: 'mock-model' },
      toolsCtx: { home, sessionRules: new Map(), pending: new Map() },
      runs: new Map(), log, onEvent: () => {},
    });
    try { journal = fs.readFileSync(path.join(logsDir, 'agent.log'), 'utf8'); } catch (_) {}
  } finally { await mock.close(); }

  const routed = router.route('regarde le docker compose du projet').tools;
  check('le routeur choisit bien des outils pour cette consigne', routed.length > 0, routed.join(','));
  check('le tour a vraiment appele le modele', mock.chats.length > 0, 'chats=' + mock.chats.length);

  const surf = surfaceLine(journal);
  check('la ligne "outils exposes au modele" existe', !!surf, 'absente');
  const noms = (surf && surf.noms) || [];
  check('le plafond a bien ete applique (journal)', journal.indexOf('outils plafonnes par le profil') !== -1);
  check('la restauration a bien eu lieu (journal)', journal.indexOf('outils routes preserves malgre le plafond') !== -1);
  const manquants = routed.filter((n) => noms.indexOf(n) === -1);
  check('AUCUN outil choisi par le routeur n a ete retire', manquants.length === 0, 'manquants=' + manquants.join(','));
  check('les outils de service restent la', noms.indexOf('reply') !== -1 && noms.indexOf('done') !== -1, noms.join(','));
  check('la surface envoyee au modele est celle du journal',
    mock.chats.length > 0 && (mock.chats[0].tools || []).map((x) => x.function.name).sort().join(',') === noms.slice().sort().join(','),
    'envoye=' + (mock.chats[0] && (mock.chats[0].tools || []).length));

  // CONTROLE NEGATIF : le plafond, SEUL, retire ces outils.
  const cap = capabilities.resolve('mock-model', { home });
  check('le profil admin est bien lu (toolsMax=3)', cap && cap.profile && cap.profile.toolsMax === 3,
    String(cap && cap.profile && cap.profile.toolsMax));
  const faux = [{ function: { name: 'reply' } }, { function: { name: 'done' } },
    { function: { name: 'read' } }, { function: { name: 'edit' } }]
    .concat(routed.map((n) => ({ function: { name: n } })));
  const limite = capabilities.limitTools(faux, cap);
  const perdus = routed.filter((n) => limite.map((x) => x.function.name).indexOf(n) === -1);
  check('CONTROLE NEGATIF : le plafond seul aurait perdu au moins un outil route',
    perdus.length > 0, 'perdus=' + perdus.join(','));

  console.log('');
  if (!fails.length) { console.log('P72 plafond/routeur [faux fournisseur, moteur seul] : ' + pass + ' checks passed (all green)'); process.exit(0); }
  console.log('P72 plafond/routeur [faux fournisseur, moteur seul] : ' + pass + ' checks passed, ' + fails.length + ' FAILED');
  for (const f of fails) console.log('  - ' + f);
  process.exit(1);
})().catch((e) => { console.log('FAIL harness :: ' + String((e && e.stack) || e).slice(0, 500)); process.exit(1); });
