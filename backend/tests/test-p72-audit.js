#!/usr/bin/env node
/**
 * SUDO STUDIO - P72-T7 : l'audit par le MOTEUR.
 *
 * Ce qui est exige : l'audit repond en <= 30 s, avec <= 1 appel modele et
 * 0 outil "skill". Ici, la preuve est faite avec un FOURNISSEUR FICTIF qui
 * COMPTE ses appels : s'il est appele, le test le voit.
 *
 * CONTROLE NEGATIF : la meme boucle, avec une consigne qui n'est PAS un audit,
 * appelle bien le modele. Sans cela, "0 appel" ne prouverait rien (il pourrait
 * venir du fait que le modele n'est jamais joignable).
 *
 * Lancer : node backend/tests/test-p72-audit.js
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
      res.end(JSON.stringify({ object: 'list', data: [{ id: 'mock-model' }] }));
      return;
    }
    if (req.method === 'POST' && u.pathname === '/v1/chat/completions') {
      let raw = '';
      req.on('data', (c) => { raw += c; });
      req.on('end', () => {
        try { chats.push(JSON.parse(raw)); } catch (_) { chats.push({}); }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ choices: [{ message: { content: 'rien a signaler' } }] }));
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

async function turn(proj, home, prompt) {
  const store = new SessionStore({ dir: path.join(home, 'store-' + Math.random().toString(36).slice(2, 8)) });
  const s = store.create({ title: 't', projectRoot: proj });
  const logsDir = path.join(home, 'logs');
  const log = createLogger({ logsDir, component: 'agent' });
  const mock = await fakeProvider();
  const events = [];
  try {
    const t0 = Date.now();
    const out = await runTurn({
      store, sessionId: s.id, prompt, corr: 'p72-audit',
      provider: { type: 'local', baseUrl: 'http://127.0.0.1:' + mock.port, model: 'mock-model' },
      toolsCtx: { home, sessionRules: new Map(), pending: new Map() },
      runs: new Map(), log, onEvent: (e) => { try { events.push(e); } catch (_) {} },
    });
    const ms = Date.now() - t0;
    let journal = '';
    try { journal = fs.readFileSync(path.join(logsDir, 'agent.log'), 'utf8'); } catch (_) {}
    return { out, ms, journal, chats: mock.chats, events };
  } finally { await mock.close(); }
}

(async () => {
  const proj = tmp('p72-audit-proj');
  fs.writeFileSync(path.join(proj, 'README.md'), '# projet propre\n');
  fs.writeFileSync(path.join(proj, 'package.json'), JSON.stringify({ name: 'x', version: '1.0.0' }, null, 1));
  const home = tmp('p72-audit-home');

  const a = await turn(proj, home, 'fais un audit de securite du projet');
  check('T7 l audit a bien ete reconnu (code audit)', a.out && a.out.code === 'audit', JSON.stringify(a.out).slice(0, 200));
  check('T7 l audit repond en moins de 30 s', a.ms <= 30000, a.ms + ' ms');
  check('T7 l audit n appelle PAS le modele', a.chats.length === 0, 'appels=' + a.chats.length);
  check('T7 le journal le dit explicitement',
    a.journal.indexOf('audit deterministe (sans modele)') !== -1, 'ligne absente');
  const msg = (a.events.filter((e) => e.type === 'message.done').pop() || {}).text || '';
  check('T7 la reponse est en francais et non vide', msg.length > 20 && /audit/i.test(msg), msg.slice(0, 120));
  check('T7 aucun outil "skill" dans le tour',
    a.journal.indexOf('outils exposes au modele') === -1 ||
    !/noms=[^ ]*skill/.test(a.journal), 'skill expose');
  const done = a.events.filter((e) => e.type === 'turn.done').pop() || {};
  check('T7 le tour se termine honnetement (TERMINE, stopReason=audit)',
    done.status === 'TERMINE' && done.stopReason === 'audit', JSON.stringify({ s: done.status, r: done.stopReason }));

  // CONTROLE NEGATIF : une consigne qui n'est pas un audit appelle le modele.
  const b = await turn(proj, home, 'explique moi ce que fait ce projet');
  check('T7- CONTROLE NEGATIF : hors audit, le modele est bien appele',
    b.chats.length > 0, 'appels=' + b.chats.length);

  console.log('');
  if (!fails.length) { console.log('P72 audit [faux fournisseur, moteur seul] : ' + pass + ' checks passed (all green)'); process.exit(0); }
  console.log('P72 audit [faux fournisseur, moteur seul] : ' + pass + ' checks passed, ' + fails.length + ' FAILED');
  for (const f of fails) console.log('  - ' + f);
  process.exit(1);
})().catch((e) => { console.log('FAIL harness :: ' + String((e && e.stack) || e).slice(0, 500)); process.exit(1); });
