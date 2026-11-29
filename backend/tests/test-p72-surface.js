#!/usr/bin/env node
/**
 * SUDO STUDIO - P72 partie A6/C13/C14 : la surface d'outils REELLEMENT exposee.
 *
 * Un tour complet est joue avec un FOURNISSEUR FICTIF (moteur seul) : aucune
 * preuve "vrai modele" n'est revendiquee ici. Ce qui est prouve :
 *
 *   A6  chaque tour ecrit une ligne "outils exposes au modele" (nombre, noms,
 *       raison de chaque outil) ;
 *   C13 sans skill actif, "skill"/"skill_load" ne sont PAS envoyes au modele ;
 *       sans MCP configure, "mcp_call" n'est pas envoye non plus ;
 *   C13' CONTROLE NEGATIF : avec un skill ACTIF, "skill" revient ;
 *   T1  la ligne "chemin rapide | intention=... | appelsModele=0" est ecrite et
 *       le fichier est reellement supprime, sans appel modele.
 *
 * Lancer : node backend/tests/test-p72-surface.js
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
const skillsMod = require(path.join(SRC, 'skills.js'));

let pass = 0;
const fails = [];
function check(name, cond, detail) {
  if (cond) { pass += 1; console.log('ok - ' + name); }
  else { fails.push(name + (detail ? ' :: ' + detail : '')); console.log('FAIL ' + name + (detail ? ' :: ' + detail : '')); }
}
function tmp(p) { return fs.mkdtempSync(path.join(os.tmpdir(), p + '-')); }

function fakeProvider() {
  const queue = [{ content: 'bonjour' }, { content: 'fin' }];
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
        let body = null;
        try { body = JSON.parse(raw); } catch (_) { body = {}; }
        chats.push(body);
        const next = queue.length ? queue.shift() : { content: 'fin' };
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ choices: [{ message: { content: next.content } }] }));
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

function lastSurface(journal) {
  const lines = journal.split('\n').filter((l) => l.indexOf('outils exposes au modele') !== -1);
  if (!lines.length) return null;
  const l = lines[lines.length - 1];
  const count = (l.match(/count=(\d+)/) || [])[1];
  const noms = String((l.match(/noms=([^ ]*)/) || [])[1] || '').split(',').filter(Boolean);
  const raisonsTxt = (l.match(/raisons=(\{.*\})/) || [])[1] || '{}';
  let raisons = {};
  try { raisons = JSON.parse(raisonsTxt); } catch (_) { raisons = {}; }
  return { line: l, count: count === undefined ? null : Number(count), noms, raisons };
}

async function turnOnce(proj, home, prompt, opts) {
  opts = opts || {};
  const store = new SessionStore({ dir: path.join(home, 'store') });
  const s = store.create({ title: 't', projectRoot: proj });
  const logsDir = path.join(home, 'logs');
  const log = createLogger({ logsDir, component: 'agent' });
  const mock = await fakeProvider();
  try {
    const out = await runTurn({
      store, sessionId: s.id, prompt, corr: 'p72-surface',
      approve: !!opts.approve, confirmProtected: !!opts.confirmProtected,
      provider: { type: 'local', baseUrl: 'http://127.0.0.1:' + mock.port, model: 'mock-model' },
      toolsCtx: { home, sessionRules: new Map(), pending: new Map() },
      runs: new Map(), log, onEvent: () => {},
    });
    let journal = '';
    try { journal = fs.readFileSync(path.join(logsDir, 'agent.log'), 'utf8'); } catch (_) {}
    return { out, journal, chats: mock.chats };
  } finally { await mock.close(); }
}

(async () => {
  // ------------------------------------------------- A6 + C13 : rien d actif
  const proj = tmp('p72-proj');
  fs.writeFileSync(path.join(proj, 'README.md'), '# projet\n');
  const home = tmp('p72-home');
  const a = await turnOnce(proj, home, 'bonjour');
  const surf = lastSurface(a.journal);
  check('A6 un tour ecrit la ligne "outils exposes au modele"', !!surf, 'aucune ligne');
  check('A6 la ligne porte le nombre et les noms', !!surf && typeof surf.count === 'number' && surf.noms.length > 0,
    JSON.stringify(surf && { count: surf.count, noms: surf.noms }));
  check('A6 la ligne porte une raison par outil',
    !!surf && Object.keys(surf.raisons).length >= surf.noms.length,
    JSON.stringify(surf && surf.raisons).slice(0, 200));
  const noms = (surf && surf.noms) || [];
  check('C13 "skill" n est PAS expose sans skill actif', noms.indexOf('skill') === -1, noms.join(','));
  check('C13 "skill_load" n est PAS expose sans skill actif', noms.indexOf('skill_load') === -1, noms.join(','));
  check('C13 "mcp_call" n est PAS expose sans MCP configure', noms.indexOf('mcp_call') === -1, noms.join(','));
  check('C13 le journal explique le retrait (aucun skill actif)',
    a.journal.indexOf('outils retires (aucun skill actif)') !== -1, 'ligne absente');
  check('A6 les outils de service restent exposes',
    noms.indexOf('reply') !== -1 && noms.indexOf('done') !== -1, noms.join(','));

  // skill_load / mcp_call ne sont proposes que si la consigne les cite : on les
  // cite pour que la garde ait vraiment quelque chose a retirer.
  const home1b = tmp('p72-home1b');
  const c = await turnOnce(proj, home1b, 'utilise skill_load et mcp_call pour verifier');
  const surfC = lastSurface(c.journal);
  const nomsC = (surfC && surfC.noms) || [];
  check('C13 "skill_load" cite dans la consigne est retire sans skill actif',
    nomsC.indexOf('skill_load') === -1 && c.journal.indexOf('outils retires (aucun skill actif)') !== -1,
    nomsC.join(','));
  // NOTE HONNETE : le constructeur de schemas ne propose jamais mcp_call quand
  // aucun serveur MCP n'est configure ; la garde C13-MCP est une SECONDE
  // barriere, jamais declenchee sur ce chemin. Le resultat visible est prouve.
  check('C13 "mcp_call" n est jamais envoye sans MCP configure',
    nomsC.indexOf('mcp_call') === -1, nomsC.join(','));
  check('C13 le modele ne recoit QUE la surface reelle (aucun outil fantome)',
    !!surfC && surfC.count === nomsC.length, 'count=' + (surfC && surfC.count) + ' noms=' + nomsC.length);

  // ------------------------------------- C13' CONTROLE NEGATIF : skill ACTIF
  const home2 = tmp('p72-home2');
  const dir = path.join(skillsMod.globalDir(home2), 'resume-projet');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'SKILL.md'),
    '---\nname: resume-projet\ndescription: resume un projet\nversion: 1.0.0\n---\nInstructions.\n');
  const on = skillsMod.setActive(home2, proj, 'global', 'resume-projet', true);
  check('C13\' le skill de controle est bien actif', on && on.ok === true, JSON.stringify(on));
  const b = await turnOnce(proj, home2, 'bonjour');
  const surf2 = lastSurface(b.journal);
  const noms2 = (surf2 && surf2.noms) || [];
  check('C13\' CONTROLE NEGATIF : avec un skill actif, "skill" EST expose',
    noms2.indexOf('skill') !== -1, noms2.join(','));

  // ------------------------- la ligne de journal qui PROUVE le chemin rapide
  {
    const proj3 = tmp('p72-proj3');
    fs.mkdirSync(path.join(proj3, 'docs'), { recursive: true });
    fs.writeFileSync(path.join(proj3, 'docs', 'note.md'), 'note\n');
    const home3 = tmp('p72-home3');
    const old = process.env.SUDO_P70_FASTPATH;
    process.env.SUDO_P70_FASTPATH = '1';
    let d = null;
    try { d = await turnOnce(proj3, home3, 'supprime docs/note.md', { approve: true }); }
    finally {
      if (old === undefined) delete process.env.SUDO_P70_FASTPATH;
      else process.env.SUDO_P70_FASTPATH = old;
    }
    const ligne = d.journal.split('\n').filter((l) => l.indexOf('chemin rapide | intention=') !== -1);
    check('T1 la ligne "chemin rapide | intention=... | appelsModele=..." est ecrite', ligne.length > 0, 'absente');
    check('T1 la ligne annonce 0 appel modele',
      ligne.length > 0 && /appelsModele=0\b/.test(ligne[ligne.length - 1]), (ligne[0] || '').slice(0, 160));
    check('T1 la ligne nomme l intention reconnue',
      ligne.length > 0 && /intention=delete\b/.test(ligne[ligne.length - 1]), (ligne[0] || '').slice(0, 160));
    check('T1 le fichier est reellement supprime par le tour',
      !fs.existsSync(path.join(proj3, 'docs', 'note.md')));
    check('T1 aucun appel modele sur ce tour',
      (d.out && (d.out.modelCalls === 0 || d.out.modelCalls === undefined)) && d.chats.length === 0,
      'chats=' + d.chats.length);
  }

  console.log('');
  if (!fails.length) { console.log('P72 surface [faux fournisseur, moteur seul] : ' + pass + ' checks passed (all green)'); process.exit(0); }
  console.log('P72 surface [faux fournisseur, moteur seul] : ' + pass + ' checks passed, ' + fails.length + ' FAILED');
  for (const f of fails) console.log('  - ' + f);
  process.exit(1);
})().catch((e) => { console.log('FAIL harness :: ' + String((e && e.stack) || e).slice(0, 500)); process.exit(1); });
