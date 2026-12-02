#!/usr/bin/env node
/**
 * SUDO STUDIO - P73-A : TEST AU NIVEAU DU PANNEAU (le seul qui prouve ce que
 * l'ecran affiche).
 *
 * Chaine REELLE, de bout en bout :
 *   1. un VRAI AgentServer (le lanceur du produit) execute mes phrases exactes
 *      avec un fournisseur STUB local ;
 *   2. les evenements SSE enregistres passent par le VRAI AgentEngine._onSse
 *      (c'est le traducteur evenements -> messages du panneau) ;
 *   3. le VRAI script du panneau (getWebviewHtml -> <script>) tourne dans un DOM
 *      simule (jsdom), et on lit le TEXTE AFFICHE.
 *
 * Cause racine D1 (journal du 02/12) : AgentEngine jetait o.text sur
 * message.done. Les chemins SANS MODELE (calcul, audit, chemin rapide,
 * plateforme) n'envoient aucun message.delta : leur reponse n'arrivait donc
 * jamais a l'ecran ("Build termine" seul). Ce test le verifie sur le DOM.
 *
 * Controle negatif : avec l'ANCIEN rendu (o.text jete), le meme scenario doit
 * laisser le DOM SANS le resultat. Si ce n'est pas le cas, le test echoue.
 *
 * ASCII only. Aucun reseau externe.
 */
'use strict';

const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const Module = require('module');

const ROOT = path.join(__dirname, '..', '..');
const { AgentServer } = require(path.join(ROOT, 'sudo-ai-extension', 'src', 'agent', 'AgentServer.js'));
const SERVER_JS = path.join(ROOT, 'sudo-agent', 'src', 'server.js');

let pass = 0;
const fails = [];
function check(name, cond, detail) {
  if (cond) { pass += 1; console.log('ok - ' + name); }
  else { fails.push(name + (detail ? ' :: ' + detail : '')); console.log('FAIL ' + name + (detail ? ' :: ' + detail : '')); }
}
function tmp(p) { return fs.mkdtempSync(path.join(os.tmpdir(), p + '-')); }
function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

// --- l'hote de l'extension n'existe pas sous Node : on le simule UNIQUEMENT
// --- pour pouvoir charger le module du panneau (aucune logique n'en depend).
const origLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === 'vscode') {
    return {
      window: { createWebviewPanel: () => ({}), showInformationMessage: () => {} },
      workspace: { getConfiguration: () => ({ get: () => undefined, update: () => {} }) },
      Uri: { joinPath: () => ({}), file: () => ({}) },
      ViewColumn: { Beside: 2, Active: -1 },
      EventEmitter: class { constructor() { this.event = () => {}; } fire() {} dispose() {} },
      Disposable: class { dispose() {} },
      commands: { registerCommand: () => ({ dispose() {} }) },
      env: { openExternal: () => {} },
      extensions: { getExtension: () => null },
    };
  }
  return origLoad.call(this, request, parent, isMain);
};

const { getWebviewHtml } = require(path.join(ROOT, 'sudo-ai-extension', 'src', 'agent', 'AgentPanel.js'));
const { AgentEngine } = require(path.join(ROOT, 'sudo-ai-extension', 'src', 'agent', 'AgentEngine.js'));
const { JSDOM } = require('jsdom');

// ------------------------------------------------------------------ stub LLM
function stubProvider() {
  const srv = http.createServer((req, res) => {
    const u = new URL(req.url || '/', 'http://x');
    if (req.method === 'GET' && u.pathname === '/v1/models') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ object: 'list', data: [{ id: 'stub-p73' }] }));
      return;
    }
    if (req.method === 'POST' && u.pathname === '/v1/chat/completions') {
      let raw = '';
      req.on('data', (c) => { raw += c; });
      req.on('end', () => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ choices: [{ message: { content: 'reponse du stub' } }] }));
      });
      return;
    }
    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end('{}');
  });
  return new Promise((resolve) => {
    srv.listen(0, '127.0.0.1', () => resolve({
      url: 'http://127.0.0.1:' + srv.address().port,
      close: () => new Promise((r) => srv.close(() => r())),
    }));
  });
}

// ------------------------------------------------- le traducteur du panneau
// On appelle le VRAI AgentEngine._onSse avec un objet minimal : c'est la
// fonction de production, pas une reimplementation de test.
function traducteur(opts) {
  const msgs = [];
  const fake = {
    _sseText: '',
    _raw(type, obj) { msgs.push(Object.assign({ type }, obj)); },
    _leg() {},
  };
  fake._onSse = AgentEngine.prototype._onSse;
  return {
    msgs,
    feed(sid, type, obj) {
      if (opts && opts.ancienRendu && type === 'message.done') {
        // ANCIEN comportement (avant P73-A) : le texte est jete.
        fake._raw('delta', { text: '', done: true, sessionId: sid });
        return;
      }
      fake._onSse(sid, type, obj, () => {});
    },
  };
}

// ------------------------------------------------------------ le DOM du pan
function monterPanneau() {
  const html = getWebviewHtml({
    nonce: 'p73test', cspSource: '', codiconUri: '', tokensUri: '', hljsUri: '',
    variant: 'build',
  });
  const posted = [];
  // acquireVsCodeApi : le pont webview -> hote. Il doit exister AVANT que le
  // script du panneau s'execute (beforeParse), comme dans le vrai webview.
  const dom = new JSDOM(html, {
    runScripts: 'dangerously', pretendToBeVisual: true,
    beforeParse(window) {
      window.acquireVsCodeApi = () => ({
        postMessage: (m) => posted.push(m),
        getState: () => null,
        setState: () => {},
      });
    },
  });
  // On lit le FIL (la conversation), jamais <style> : le CSS contient des
  // nombres (2px) qui fausseraient toute comparaison de texte.
  const texte = () => {
    const t = dom.window.document.getElementById('thread');
    return (t ? t.textContent : '') || '';
  };
  return { dom, posted, texte };
}

function poster(pan, m) {
  pan.dom.window.dispatchEvent(new pan.dom.window.MessageEvent('message', { data: m }));
}

// --------------------------------------------------------------------- tour
async function tour(srv, sid, prompt, opts) {
  opts = opts || {};
  const events = [];
  const p = srv.stream('/sessions/' + sid + '/messages', { prompt }, (ev, data) => {
    events.push({ ev, data });
  }, { timeoutMs: opts.timeoutMs || 60000 });
  for (let i = 0; i < (opts.approvals || 0); i += 1) {
    let id = null;
    for (let k = 0; k < 120 && !id; k += 1) {
      const q = await new Promise((resolve) => {
        const req = http.request({ host: '127.0.0.1', port: srv.port, path: '/sessions/' + sid + '/approvals',
          headers: { Authorization: 'Bearer ' + srv.token } }, (res) => {
          let raw = ''; res.on('data', (c) => { raw += c; });
          res.on('end', () => { try { resolve(JSON.parse(raw)); } catch (_) { resolve({}); } });
        });
        req.on('error', () => resolve({})); req.end();
      });
      if (q && q.pending && q.pending.length) id = q.pending[0].id;
      else await sleep(50);
    }
    if (!id) break;
    await new Promise((resolve) => {
      const body = JSON.stringify({ requestId: id, decision: 'once' });
      const req = http.request({ host: '127.0.0.1', port: srv.port, path: '/sessions/' + sid + '/approvals',
        method: 'POST', headers: { Authorization: 'Bearer ' + srv.token, 'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(body) } }, (res) => { res.resume(); res.on('end', resolve); });
      req.on('error', resolve); req.write(body); req.end();
    });
  }
  const out = await p;
  return { out, events };
}

// Rend un tour dans le panneau et renvoie le texte AFFICHE.
function rendre(events, sid) {
  const pan = monterPanneau();
  const tr = traducteur({});
  poster(pan, { type: 'started', mode: 'build' });
  for (const e of events) tr.feed(sid, e.ev, e.data);
  for (const m of tr.msgs) poster(pan, m);
  return pan;
}

(async () => {
  const stub = await stubProvider();
  const proj = tmp('p73proj');
  fs.mkdirSync(path.join(proj, '.github', 'workflows'), { recursive: true });
  fs.writeFileSync(path.join(proj, '.github', 'workflows', 'ci.yml'), 'name: ci\n');
  fs.writeFileSync(path.join(proj, 'README.md'), '# projet p73\n');
  const home = tmp('p73home');
  const logsDir = path.join(home, 'logs');
  const srv = new AgentServer({
    provider: { type: 'local', baseUrl: stub.url, model: 'stub-p73' },
    serverPath: SERVER_JS, nodePath: process.execPath, useNode: true,
    home, storeDir: path.join(home, 'store'), logsDir,
    handshakeTimeoutMs: 30000, killTimeoutMs: 2000,
  });
  try {
    await srv.start();
    const s = await new Promise((resolve) => {
      const body = JSON.stringify({ title: 'p73', projectRoot: proj });
      const req = http.request({ host: '127.0.0.1', port: srv.port, path: '/sessions', method: 'POST',
        headers: { Authorization: 'Bearer ' + srv.token, 'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(body) } }, (res) => {
        let raw = ''; res.on('data', (c) => { raw += c; });
        res.on('end', () => { try { resolve(JSON.parse(raw)); } catch (_) { resolve({}); } });
      });
      req.on('error', () => resolve({})); req.write(body); req.end();
    });
    const sid = s.id;

    // ---------------------------------------------------------- A : calcul
    const t1 = await tour(srv, sid, '1+1 font combien');
    const calcDone = t1.events.filter((e) => e.ev === 'message.done').pop();
    check('A0 le serveur envoie bien un message.done avec du texte pour "1+1 font combien"',
      !!(calcDone && calcDone.data && /2/.test(String(calcDone.data.text || ''))),
      JSON.stringify(calcDone && calcDone.data).slice(0, 160));
    const panCalc = rendre(t1.events, sid);
    check('A1 le PANNEAU affiche la reponse du calcul (le texte du resultat est dans le DOM)',
      /Resultat : 1\+1 font combien = 2/.test(panCalc.texte()),
      'texte=' + JSON.stringify(panCalc.texte().replace(/\s+/g, ' ').slice(0, 200)));

    // controle negatif : ancien rendu (o.text jete) -> rien a l'ecran
    const panOld = monterPanneau();
    const trOld = traducteur({ ancienRendu: true });
    poster(panOld, { type: 'started', mode: 'build' });
    for (const e of t1.events) trOld.feed(sid, e.ev, e.data);
    for (const m of trOld.msgs) poster(panOld, m);
    check('A2 CONTROLE NEGATIF : avec l ancien rendu, le resultat N APPARAIT PAS (rouge)',
      !/Resultat :/.test(panOld.texte()),
      'texte=' + JSON.stringify(panOld.texte().replace(/\s+/g, ' ').slice(0, 160)));

    // ------------------------------------------------------- A : suppression
    const t2 = await tour(srv, sid, 'supprime le dossier github', { approvals: 1 });
    const panDel = rendre(t2.events, sid);
    check('A3 le PANNEAU affiche la suppression du dossier (.github absent du disque)',
      !fs.existsSync(path.join(proj, '.github')) && /supprim/i.test(panDel.texte()),
      'texte=' + JSON.stringify(panDel.texte().replace(/\s+/g, ' ').slice(0, 220)));

    // ------------------------------------------------------------ A : audit
    const t3 = await tour(srv, sid, 'fais un audit de sécurité');
    const panAud = rendre(t3.events, sid);
    check('A4 le PANNEAU affiche l audit deterministe (score dans le DOM)',
      /audit de securite/i.test(panAud.texte()) && /score/i.test(panAud.texte()),
      'texte=' + JSON.stringify(panAud.texte().replace(/\s+/g, ' ').slice(0, 220)));

    // -------------------------------------------------- A : analyse de projet
    const t4 = await tour(srv, sid, 'analyse le projet');
    const panAna = rendre(t4.events, sid);
    const txt4 = panAna.texte().replace(/\s+/g, ' ');
    check('A5 le PANNEAU affiche l analyse du projet (texte non vide, sans code interne)',
      txt4.trim().length > 20 && !/await_choice|not_found|runtime_offline/.test(txt4),
      JSON.stringify(txt4.slice(0, 220)));
  } finally {
    try { srv.stop(); } catch (_) {}
    await stub.close();
  }

  console.log('');
  console.log('P73 panneau [AgentServer reel + AgentEngine reel + script du panneau dans jsdom] : ' +
    pass + ' checks passed, ' + fails.length + ' failed');
  for (const f of fails) console.log('  FAIL ' + f);
  process.exit(fails.length ? 1 : 0);
})().catch((e) => {
  console.log('FAIL harness :: ' + String((e && e.stack) || e).slice(0, 600));
  process.exit(1);
});
