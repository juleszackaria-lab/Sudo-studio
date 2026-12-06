#!/usr/bin/env node
/**
 * E1-2 : banc d'essai du panneau et du moteur, par le chemin du PRODUIT.
 *
 * Ce script ne simule pas le moteur : il instancie
 *   - le VRAI client `sudo-ai-extension/src/agent/AgentServer.js` (celui qui
 *     demarre et supervise `sudo-agent/src/server.js` en production) ;
 *   - le VRAI `AgentEngine` (SSE, approbations, evenements) ;
 *   - le VRAI script du panneau (`getWebviewHtml()`), execute dans un DOM
 *     simule : on lit ensuite le TEXTE REELLEMENT RENDU.
 * Le fournisseur de modele est un stub qui COMPTE ses appels ; le backend de
 * plateforme est un stub local (edition, environnement, runtime, doctor,
 * gestion centralisee) : sans lui, ces fonctions n'ont rien a lire sur une
 * machine de test.
 *
 * Usage : node scripts/e1/e1-panel.js
 * ASCII only.
 */
'use strict';

const { spawn } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..', '..');

// Le panneau est un module d'EXTENSION : il charge 'vscode'. Le banc fournit
// l'API minimale, et NOTE chaque commande executee (c'est ainsi qu'on prouve le
// rafraichissement de l'explorateur et la revelation du fichier).
const vscodeCalls = [];
const fakeVscode = {
  commands: { executeCommand: (cmd, arg) => { vscodeCalls.push({ cmd, arg: arg && arg.fsPath ? arg.fsPath : arg }); return Promise.resolve(); } },
  Uri: { file: (p) => ({ fsPath: p, scheme: 'file' }), parse: (p) => ({ fsPath: p }) },
  workspace: { workspaceFolders: [], getConfiguration: () => ({ get: () => undefined }),
    onDidChangeWorkspaceFolders: () => ({ dispose() {} }) },
  window: { showErrorMessage: () => Promise.resolve(), showInformationMessage: () => Promise.resolve(),
    createWebviewPanel: () => ({ webview: { onDidReceiveMessage: () => ({ dispose() {} }), postMessage: () => {}, html: '', asWebviewUri: (u) => u, cspSource: '' }, onDidDispose: () => ({ dispose() {} }), dispose() {} }),
    activeTextEditor: null, createOutputChannel: () => ({ appendLine() {}, dispose() {} }) },
  ViewColumn: { One: 1, Two: 2 }, EventEmitter: class { constructor() { this.event = () => ({ dispose() {} }); } fire() {} dispose() {} },
  StatusBarAlignment: { Left: 1, Right: 2 },
  TextDocumentChangeReason: {}, DiagnosticSeverity: { Error: 0 },
  Range: class { constructor(a, b, c, d) { this.start = a; this.end = b; this.s = c; this.e = d; } },
  Position: class { constructor(l, c) { this.line = l; this.character = c; } },
  Diagnostic: class { constructor(r, m, s) { this.range = r; this.message = m; this.severity = s; } },
  languages: { createDiagnosticCollection: () => ({ set() {}, delete() {}, dispose() {} }) },
  env: { openExternal: () => Promise.resolve() },
};
const Module = require('module');
const _loadOrig = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === 'vscode') return fakeVscode;
  return _loadOrig.apply(this, arguments);
};
const EXT = path.join(ROOT, 'sudo-ai-extension', 'src', 'agent');
const { AgentServer } = require(path.join(EXT, 'AgentServer'));
const { AgentEngine } = require(path.join(EXT, 'AgentEngine'));
const panelMod = require(path.join(EXT, 'AgentPanel'));
const changesMod = require(path.join(EXT, 'changes'));
const msgFr = require(path.join(ROOT, 'sudo-agent', 'src', 'msgFr'));

// --------------------------------------------------------------- mini DOM
function makeDom() {
  const nodes = [];
  function el(tag) {
    const e = {
      tagName: String(tag || 'div').toUpperCase(),
      className: '', id: '', type: '', value: '', placeholder: '',
      textContent: '', innerHTML: '', disabled: false, open: false,
      scrollTop: 0, scrollHeight: 0, children: [], parentNode: null,
      style: {}, dataset: {}, attrs: {},
      classList: {
        add() {}, remove() {}, toggle() {}, contains() { return false; },
      },
      setAttribute(k, v) { e.attrs[k] = v; },
      getAttribute(k) { return e.attrs[k] === undefined ? null : e.attrs[k]; },
      removeAttribute(k) { delete e.attrs[k]; },
      appendChild(c) { c.parentNode = e; e.children.push(c); if (c.id) byId[c.id] = c; return c; },
      removeChild(c) { const i = e.children.indexOf(c); if (i >= 0) e.children.splice(i, 1); return c; },
      remove() { if (e.parentNode) e.parentNode.removeChild(e); },
      insertBefore(c) { return e.appendChild(c); },
      addEventListener() {}, removeEventListener() {}, focus() {}, select() {},
      querySelectorAll() { return []; }, querySelector() { return null; },
      querySelectorAllIn() { return []; },
      contains() { return false; },
      click() {},
    };
    nodes.push(e);
    return e;
  }
  const byId = {};
  const document = {
    createElement: el,
    createTextNode: (t) => ({ textContent: String(t) }),
    getElementById(id) { if (!byId[id]) { const e = el('div'); e.id = id; byId[id] = e; } return byId[id]; },
    querySelectorAll() { return []; },
    querySelector() { return null; },
    addEventListener() {}, execCommand() { return true; },
    body: el('body'), head: el('head'), documentElement: el('html'),
  };
  return { nodes, el, document, byId };
}

/** Texte visible d'un noeud (textContent recursif). */
function textOf(n) {
  if (!n) return '';
  let s = String(n.textContent || '');
  for (const c of (n.children || [])) s += '\n' + textOf(c);
  return s;
}

/** Lance le script du panneau (le vrai) avec un DOM simule. */
function bootPanel() {
  const html = panelMod.getWebviewHtml({ nonce: 'n', cspSource: 'vscode-resource:', codiconUri: 'c.js' });
  // le panneau livre PLUSIEURS blocs de script (shim puis code du panneau) :
  // on les execute TOUS, dans l'ordre du document.
  const parts = [];
  const re = /<script[^>]*>([\s\S]*?)<\/script>/g;
  let mm = null;
  while ((mm = re.exec(html)) !== null) parts.push(mm[1]);
  if (!parts.length) throw new Error('script du panneau introuvable dans getWebviewHtml');
  const dom = makeDom();
  const posted = [];
  const listeners = [];
  const window = {
    addEventListener(t, f) { if (t === 'message') listeners.push(f); },
    removeEventListener() {},
    acquireVsCodeApi() { return { postMessage(m2) { posted.push(m2); }, setState() {}, getState() { return null; } }; },
    setTimeout: (f, ms) => setTimeout(f, Math.min(Number(ms) || 0, 5)),
    clearTimeout, setInterval: () => 0, clearInterval, addEventListener2: null,
  };
  const sandbox = {
    window, document: dom.document, console: { log() {}, warn() {}, error() {} },
    acquireVsCodeApi: window.acquireVsCodeApi,
    setTimeout: window.setTimeout, clearTimeout, setInterval: () => 0, clearInterval,
    navigator: { clipboard: { writeText: () => Promise.resolve() } },
    CSS: { escape: (s) => String(s) },
    requestAnimationFrame: (f) => setTimeout(f, 0),
  };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  parts.forEach((code, i) => {
    if (!String(code).trim()) return;
    vm.runInContext(code, sandbox, { filename: 'AgentPanel.webview.' + i + '.js' });
  });
  const receive = (msg) => { for (const l of listeners) l({ data: msg }); };
  const thread = () => {
    // le fil est le dernier element de #thread connu du script : on le retrouve
    // par son contenu (le script cree un noeud div#thread via getElementById).
    return dom.byId.thread || null;
  };
  return { dom, receive, posted, thread };
}

// ------------------------------------------------------------- stubs
function startStubProvider() {
  const state = { calls: 0, prompts: [] };
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      let body = '';
      req.on('data', (c) => { body += c; });
      req.on('end', () => {
        const url = String(req.url || '');
        if (url.indexOf('/v1/models') === 0) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ object: 'list', data: [{ id: 'stub-e1', object: 'model' }] }));
          return;
        }
        if (url.indexOf('chat/completions') !== -1) {
          state.calls += 1;
          let parsed = null;
          try { parsed = JSON.parse(body); } catch (_) { parsed = null; }
          state.prompts.push(parsed);
          const all = JSON.stringify(parsed || {});
          // Le stub obeit a UNE consigne : ecrire un fichier (pour prouver la
          // liste des changements et le rafraichissement de l'explorateur).
          const wantsWrite = /ECRIS-MOI-UN-FICHIER/.test(all);
          res.writeHead(200, { 'Content-Type': 'application/json' });
          if (wantsWrite && state.armWrite) {
            res.end(JSON.stringify({
              id: 'stub', object: 'chat.completion', model: 'stub-e1',
              choices: [{ index: 0, finish_reason: 'tool_calls', message: { role: 'assistant', content: '',
                tool_calls: [{ id: 'c1', type: 'function',
                  function: { name: 'write', arguments: JSON.stringify({ file: 'lib/nouveau.js', content: 'module.exports = 1;\n' }) } }] } }],
              usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
            }));
            return;
          }
          res.end(JSON.stringify({
            id: 'stub', object: 'chat.completion', model: 'stub-e1',
            choices: [{ index: 0, message: { role: 'assistant', content: 'REPONSE DU MODELE (stub) : rien de reel.' }, finish_reason: 'stop' }],
            usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
          }));
          return;
        }
        res.writeHead(404); res.end('{}');
      });
    });
    srv.listen(0, '127.0.0.1', () => resolve({ srv, state, port: srv.address().port }));
  });
}

function startStubBackend(state) {
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      const url = String(req.url || '');
      const json = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
      if (url.indexOf('/api/platform/edition') === 0) {
        // Edition volontairement SANS devops ni admin : la preuve doit dire
        // \"non incluse dans votre edition\" et ne jamais contourner.
        return json(200, { edition: 'free', features: { doctor: true, environment: true,
          security: true, devops: false, admin: false } });
      }
      if (url.indexOf('/api/environment/status') === 0) {
        return json(200, { node: process.version, npm: '10.0.0', git: 'git version 2.43.0',
          python: 'absent', sdks: [{ nom: 'node', version: process.version, present: true },
            { nom: 'python', version: null, present: false }] });
      }
      if (url.indexOf('/api/supervisor/runtime-status') === 0) {
        return json(200, { running: true, model: 'stub-e1', port: 6000 });
      }
      if (url.indexOf('/api/system/doctor') === 0) {
        return json(200, { score: 75, results: [
          { name: 'node', status: 'ok', value: process.version },
          { name: 'git', status: 'ok', value: '2.43.0' },
          { name: 'python', status: 'error', value: null, fix: 'winget install Python.Python.3.12' } ] });
      }
      if (url.indexOf('/api/admin/') === 0) {
        return json(403, { edition: 'free', feature: 'admin', error: 'not in edition' });
      }
      json(404, {});
    });
    srv.listen(0, '127.0.0.1', () => resolve({ srv, port: srv.address().port }));
  });
}

// ------------------------------------------------------------- projet d'essai
function makeProject() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'e1p-projet-'));
  const w = (rel, content) => {
    const p = path.join(dir, rel);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, content);
  };
  w('package.json', JSON.stringify({ name: 'demo', version: '1.0.0', scripts: { test: 'node t.js' } }, null, 2));
  w('README.md', '# Demo\n\nProjet de demonstration.\n');
  w('.github/workflows/ci.yml', 'name: CI\non: [push]\njobs:\n  build:\n    runs-on: ubuntu-latest\n    steps:\n      - uses: actions/checkout@v4\n');
  w('src/app/page.jsx', 'export default function Page() { return <main>demo</main>; }\n');
  w('lib/util.js', 'module.exports = { add: (a, b) => a + b };\n');
  w('notes.txt', 'a supprimer\n');
  w('.gitignore', 'node_modules\n');
  return dir;
}

function snapshot(dir) {
  const out = [];
  const walk = (rel) => {
    const abs = path.join(dir, rel);
    let ents = [];
    try { ents = fs.readdirSync(abs, { withFileTypes: true }); } catch (_) { return; }
    ents.sort((a, b) => (a.name < b.name ? -1 : 1));
    for (const e of ents) {
      const r = rel ? rel + '/' + e.name : e.name;
      if (e.isDirectory()) { out.push(r + '/'); walk(r); }
      else out.push(r + ' ' + crypto.createHash('sha256').update(fs.readFileSync(path.join(dir, r))).digest('hex').slice(0, 10));
    }
  };
  walk('');
  return out;
}

// ------------------------------------------------------------- programme
(async () => {
  const project = makeProject();
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'e1p-etat-'));
  const logsDir = path.join(home, 'logs');
  fs.mkdirSync(logsDir, { recursive: true });
  fs.writeFileSync(path.join(logsDir, 'agent.log'),
    '2026-09-24T08:00:00Z [INFO ] demarrage\n' +
    '2026-09-24T08:00:01Z [ERROR] runtime local injoignable : port 6000\n' +
    '2026-09-24T08:00:02Z [WARN ] modele absent, relance\n');
  fs.writeFileSync(path.join(logsDir, 'runtime.log'), '2026-09-24T08:00:01Z [ERROR] CUDA indisponible\n');

  const stub = await startStubProvider();
  const backend = await startStubBackend({});

  // Le produit : AgentServer + AgentEngine + script du panneau.
  process.env.SUDO_BACKEND_URL = 'http://127.0.0.1:' + backend.port;
  process.env.SUDO_STUDIO_LOGS = logsDir;
  delete process.env.SUDO_P70_FASTPATH;
  const server = new AgentServer({
    provider: { type: 'local', baseUrl: 'http://127.0.0.1:' + stub.port, model: 'stub-e1' },
    serverPath: path.join(ROOT, 'sudo-agent', 'src', 'server.js'),
    home: home, logsDir: logsDir, useNode: true,
    logger: { info() {}, warn() {}, error() {} },
  });
  await server.start();

  const engine = new AgentEngine({ server, provider: null, projectRoot: project, mode: 'build' });
  const panel = bootPanel();
  fakeVscode.workspace.workspaceFolders = [{ uri: { fsPath: project } }];

  // Pont identique a celui du panneau (AgentPanel._ensureEngine / _onDone).
  const doneEvents = [];
  const approvalsSeen = [];
  engine.on('delta', (d) => panel.receive({ type: 'delta', text: d.text || '' }));
  engine.on('change', (d) => {
    panel.receive({ type: 'change', kind: d.kind, path: d.path, from: d.from, to: d.to });
    changesMod.applyChange({ vscode: fakeVscode, root: project, change: d });
  });
  engine.on('approval_needed', (d) => {
    panel.receive({ type: 'approval', id: d.reqId, action: d.tool,
      title: 'Approbation requise : ' + d.tool, description: d.summary || '',
      diff: d.diff || null, actionable: true });
    // L'operateur clique "Autoriser (une fois)" : on repond par le mecanisme
    // reel du moteur (aucun raccourci dans le serveur).
    approvalsSeen.push({ tool: d.tool, summary: d.summary || '', diff: (d.diff || '').slice(0, 200) });
    setTimeout(() => { try { engine.resolveApproval('once', d.reqId); } catch (_) {} }, 10);
  });
  engine.on('done', (d) => {
    doneEvents.push(d);
    // Memes phrases que le serveur (msgFr.describeEvent) : le panneau recoit ce
    // qu'il recoit en production, pas un code brut.
    let phr = {};
    try { phr = msgFr.describeEvent({ type: 'turn.done', status: d.status, reason: d.reason }) || {}; } catch (_) { phr = {}; }
    panel.receive({ type: 'done', status: d.status, reason: d.reason, reply: d.reply || '',
      sessionId: d.sessionId, statusText: phr.statusText || d.status, reasonText: phr.reasonText || '',
      retryable: !!d.retryable, filesModified: d.filesModified || [],
      proposals: d.proposals || [] });
  });

  const rows = [];
  const run = async (label, prompt) => {
    const before = snapshot(project);
    const calls0 = stub.state.calls;
    const vscode0 = vscodeCalls.length;
    const t0 = Date.now();
    panel.receive({ type: 'started', mode: 'build' });
    let res = null;
    try { res = await engine.run({ prompt, mode: 'build' }); } catch (e) { res = { ok: false, error: e.message }; }
    const ms = Date.now() - t0;
    // reponse de l'operateur si une approbation est en attente
    let approved = 0;
    for (let i = 0; i < 3 && res && res.status === 'PARTIEL' && /approval|approbation/i.test(String(res.reason || '')) === false; i++) break;
    const after = snapshot(project);
    const row = {
      label, prompt, ms, modelCalls: stub.state.calls - calls0,
      status: (res && res.status) || '?',
      reply: String((res && res.reply) || '').replace(/\s+/g, ' ').slice(0, 300),
      added: after.filter((x) => before.indexOf(x) === -1).map((x) => x.split(' ')[0]),
      removed: before.filter((x) => after.indexOf(x) === -1).map((x) => x.split(' ')[0]),
      vscodeCmds: vscodeCalls.slice(vscode0).map((c) => c.cmd).filter((v, i2, a) => a.indexOf(v) === i2),
    };
    rows.push(row);
    console.log('[' + label + '] "' + prompt + '"');
    console.log('   duree=' + ms + ' ms | appelsModele=' + row.modelCalls + ' | statut=' + row.status);
    console.log('   panneau   : ' + (row.reply || '(rien)'));
    console.log('   disque    : -' + JSON.stringify(row.removed) + ' +' + JSON.stringify(row.added));
    if (row.vscodeCmds.length) console.log('   editeur   : ' + row.vscodeCmds.join(', '));
    console.log('');
    return row;
  };

  const scripts = [
    ['A', '1+1 font combien'],
    ['B', 'analyse le projet'],
    ['C', 'lance le system doctor'],
    ['D', 'montre le pipeline CI'],
    ['E', 'quel est mon environnement'],
    ['F', 'montre les erreurs recentes'],
    ['G', 'quelle licence'],
    ['H', 'que sais-tu faire'],
    ['I', 'montre les utilisateurs'],
  ];
  for (const [label, prompt] of scripts) await run(label, prompt);

  // Changement de type RENOMMAGE : meme evenement que pour un tour pilote par
  // le modele, mais deterministe (0 appel modele) : la liste des changements et
  // l'explorateur doivent suivre exactement pareil.
  await run('J', 'renomme lib/util.js en lib/outil.js');

  // Audit deterministe : constats + correctif PROPOSE avec diff.
  await run('M', 'audit de securite');
  // Correction deterministe : approbation avec diff, puis ecriture verifiee.
  await run('N', 'corrige le gitignore');

  // Suppression puis annulation : le panneau et l'explorateur suivent.
  await run('K', 'supprime le fichier notes.txt');
  await run('L', 'annule le run');

  // Tour qui a REELLEMENT besoin du modele (explication) : il sert a lire la
  // surface d'outils exposee au modele (skill/MCP conditionnels).
  await run('P', 'raconte-moi une blague courte sur les tests');

  // Le texte REELLEMENT rendu par le panneau pour le calcul.
  const thread = panel.dom.byId.thread;
  const rendered = textOf(thread);
  const changementsAffiches = (rendered.match(/Changements \(\d+\)/g) || []);
  console.log('--- ce que le panneau a affiche (texte rendu, extrait) ---');
  console.log(rendered.split('\n').filter((l) => l.trim()).slice(0, 70).join('\n'));
  console.log('');
  console.log('--- mesures ---');
  console.log('appels modele au total : ' + stub.state.calls);
  console.log('commandes editeur      : ' + vscodeCalls.map((c) => c.cmd).filter((v, i2, a) => a.indexOf(v) === i2).join(', '));
  console.log('changements recus      : ' + doneEvents.reduce((a, d) => a + ((d.changes || []).length), 0));
  console.log('panneau "Changements"  : ' + (changementsAffiches.join(', ') || '(aucune)'));
  console.log('diff dans approbations : ' + (approvalsSeen.some((a) => a.diff) ? 'oui' : 'non'));
  let journal = '';
  try { journal = fs.readFileSync(path.join(logsDir, 'agent.log'), 'utf8'); } catch (_) { journal = ''; }
  const exposes = journal.split('\n').filter((l) => l.indexOf('outils exposes') !== -1);
  const derniere = exposes.length ? exposes[exposes.length - 1] : '';
  if (derniere) console.log('outils exposes        : ' + derniere.slice(derniere.indexOf('outils exposes')));
  const mNoms = derniere.match(/noms=([^ ]*)/);
  const nomsExposes = mNoms ? mNoms[1] : '';
  console.log('skill/MCP dans la surface : ' +
    (/(^|,)(skill|skill_load|mcp_call|mcp__)/.test(nomsExposes)
      ? 'PRESENTS (a verifier)' : 'aucun (aucun skill actif, aucun MCP configure)'));
  console.log('approbations vues      : ' + approvalsSeen.map((x) => x.tool).join(', '));
  console.log('resultat JSON          : ' + path.join(os.tmpdir(), 'e1-panel-resultat.json'));
  console.log('');
  console.log('--- etat final du projet ---');
  console.log(snapshot(project).join('\n'));

  fs.writeFileSync(path.join(os.tmpdir(), 'e1-panel-resultat.json'),
    JSON.stringify({ rows, rendered: rendered.slice(0, 20000), done: doneEvents }, null, 1));

  try { await engine.stop(); } catch (_) {}
  try { await server.stop(); } catch (_) {}
  try { stub.srv.close(); } catch (_) {}
  try { backend.srv.close(); } catch (_) {}
  process.exit(0);
})().catch((e) => {
  console.error('ECHEC DU BANC : ' + (e && e.stack || e));
  process.exit(1);
});
