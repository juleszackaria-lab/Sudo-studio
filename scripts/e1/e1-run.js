#!/usr/bin/env node
/**
 * E1-1 : banc d'essai du MODE AGENT, par le chemin du PRODUIT.
 *
 * Ce script ne simule rien : il lance `sudo-agent/src/server.js` (le serveur
 * d'agent livre, celui que l'extension demarre), avec un fournisseur STUB qui
 * COMPTE ses appels. Il envoie ensuite de vraies phrases et mesure, pour
 * chacune : duree, appels modele reellement recus par le stub, etat du disque
 * avant/apres, et la ligne de journal correspondante.
 *
 * Aucune variable de confort : pas de SUDO_P70_FASTPATH, pas de mode special.
 * Seules sont posees les variables que le produit pose lui-meme (jeton, port,
 * fournisseur) : sans elles le serveur refuse de demarrer (fail-closed).
 *
 * Usage : node scripts/e1/e1-run.js [--keep]
 * ASCII only.
 */
'use strict';

const { spawn } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const SERVER = path.join(ROOT, 'sudo-agent', 'src', 'server.js');
const keep = process.argv.indexOf('--keep') !== -1;

// ---------------------------------------------------------------- projet d'essai
function makeProject() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'e1-projet-'));
  const w = (rel, content) => {
    const p = path.join(dir, rel);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, content);
  };
  w('package.json', JSON.stringify({ name: 'demo-next', version: '1.0.0', scripts: { dev: 'next dev', build: 'next build' } }, null, 2));
  w('.github/workflows/ci-cd.yml', 'name: CI\non: [push]\njobs:\n  build:\n    runs-on: ubuntu-latest\n    steps:\n      - uses: actions/checkout@v4\n');
  w('.github/workflows/deploy.yml', 'name: Deploy\non:\n  push:\n    branches: [main]\n');
  w('docs/README.md', '# Documentation\n\nCe projet est une demonstration.\n');
  w('docs/guide.md', '# Guide\n');
  w('src/app/page.jsx', "export default function Home() { return <main>demo</main>; }\n");
  w('src/app/api/users/route.js', "export const dynamic = 'force-static';\nexport async function GET() { return Response.json({ ok: true }); }\n");
  w('lib/util.js', "module.exports = { add: (a, b) => a + b };\n");
  w('web/index.html', '<!doctype html><title>demo</title>\n');
  // un SECOND dossier nomme "app" : la resolution de "app" doit etre AMBIGUE
  w('web/app/page.jsx', '<html><body>demo</body></html>\n');
  w('notes.txt', 'a supprimer\n');
  // un vrai dossier .git (cible PROTEGEE : confirmation distincte exigee)
  w('.git/config', '[core]\n\trepositoryformatversion = 0\n');
  w('.git/HEAD', 'ref: refs/heads/main\n');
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
      else {
        let h = '';
        try { h = crypto.createHash('sha256').update(fs.readFileSync(path.join(dir, r))).digest('hex').slice(0, 12); } catch (_) { h = 'illisible'; }
        out.push(r + ' ' + h);
      }
    }
  };
  walk('');
  return out;
}

// ---------------------------------------------------------------- stub fournisseur
function startStub() {
  const state = { calls: 0, prompts: [] };
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      const url = String(req.url || '');
      if (req.method === 'GET' && url.indexOf('/v1/models') === 0) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ object: 'list', data: [{ id: 'stub-e1', object: 'model' }] }));
        return;
      }
      if (req.method === 'POST' && (url.indexOf('/v1/chat/completions') === 0 || url.indexOf('/chat/completions') === 0)) {
        state.calls += 1;
        let body = '';
        req.on('data', (c) => { body += c; });
        req.on('end', () => {
          try { state.prompts.push(JSON.parse(body)); } catch (_) { state.prompts.push(body.slice(0, 200)); }
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({
            id: 'stub', object: 'chat.completion', model: 'stub-e1',
            choices: [{ index: 0, message: { role: 'assistant', content: 'REPONSE DU MODELE (stub) : aucun travail reel.' }, finish_reason: 'stop' }],
            usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
          }));
        });
        return;
      }
      res.writeHead(404); res.end('{}');
    });
    srv.listen(0, '127.0.0.1', () => resolve({ srv, state, port: srv.address().port }));
  });
}

// ---------------------------------------------------------------- client HTTP
function req(method, port, p, body, token) {
  return new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : null;
    const r = http.request({ host: '127.0.0.1', port, path: p, method,
      headers: Object.assign({ Authorization: 'Bearer ' + token },
        data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {}) },
    (res) => {
      let b = '';
      res.on('data', (c) => { b += c; });
      res.on('end', () => { try { resolve({ status: res.statusCode, body: JSON.parse(b || '{}') }); } catch (_) { resolve({ status: res.statusCode, body: b }); } });
    });
    r.on('error', reject);
    if (data) r.write(data);
    r.end();
  });
}

function waitHealth(port, token, ms) {
  const t0 = Date.now();
  return new Promise((resolve) => {
    const tick = async () => {
      try {
        const r = await req('GET', port, '/health', null, token);
        if (r.status === 200 && r.body && r.body.ok === true) return resolve(true);
      } catch (_) { /* pas encore */ }
      if (Date.now() - t0 > ms) return resolve(false);
      setTimeout(tick, 200);
    };
    tick();
  });
}

// Un tour complet : envoie la consigne, lit le flux SSE, approuve si demande.
function turn(port, token, sessionId, prompt, opts) {
  opts = opts || {};
  return new Promise((resolve) => {
    const data = JSON.stringify({ prompt });
    const t0 = Date.now();
    const r = http.request({ host: '127.0.0.1', port, path: '/sessions/' + sessionId + '/messages', method: 'POST',
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } },
    (res) => {
      if (res.statusCode !== 200) {
        let b = ''; res.on('data', (c) => { b += c; });
        res.on('end', () => resolve({ status: 'http_' + res.statusCode, ms: Date.now() - t0, text: b.slice(0, 200), modelCalls: 0, approvals: 0 }));
        return;
      }
      let buf = '';
      let text = '';
      let stop = '';
      let status = '';
      let approvals = 0;
      let paused = false;
      res.on('data', (chunk) => {
        buf += chunk.toString('utf8');
        const parts = buf.split('\n');
        buf = parts.pop();
        for (const line of parts) {
          if (line.indexOf('data:') !== 0) continue;
          const payload = line.slice(5).trim();
          if (!payload || payload === '[DONE]') continue;
          let ev = null;
          try { ev = JSON.parse(payload); } catch (_) { continue; }
          if (ev.type === 'message.done') text = ev.text || '';
          if (ev.type === 'turn.error') { text = 'ERREUR ' + ev.code + ' : ' + ev.error; status = 'turn.error'; }
          if (ev.type === 'turn.paused') {
            paused = true;
            if (opts.stopOnPause) continue;
            // approuve automatiquement, comme le ferait l'operateur devant l'ecran
            req('GET', port, '/sessions/' + sessionId + '/approvals', null, token).then((q) => {
              const pend = (q.body && q.body.pending) || [];
              if (!pend.length) return;
              approvals += 1;
              return req('POST', port, '/sessions/' + sessionId + '/approvals', { requestId: pend[0].id, decision: 'once' }, token);
            }).catch(() => {});
          }
          if (ev.type === 'turn.done') { stop = ev.stopReason || ''; status = ev.status || ''; if (typeof ev.modelCalls === 'number') opts.modelCalls = ev.modelCalls; }
        }
      });
      res.on('end', () => resolve({ status: status || 'done', stop, text, ms: Date.now() - t0, approvals,
        modelCalls: typeof opts.modelCalls === 'number' ? opts.modelCalls : null, paused }));
    });
    r.on('error', (e) => resolve({ status: 'erreur_reseau', ms: Date.now() - t0, text: String(e.message), modelCalls: 0, approvals: 0 }));
    r.write(data);
    r.end();
  });
}

// ---------------------------------------------------------------- programme
(async () => {
  const project = makeProject();
  const etatInitial = snapshot(project);
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'e1-etat-'));
  const stub = await startStub();
  const token = crypto.randomBytes(24).toString('hex');
  const port = 7412;

  const logDir = path.join(home, 'logs');
  const env = Object.assign({}, process.env, {
    SUDO_AGENT_TOKEN: token,
    SUDO_AGENT_PORT: String(port),
    SUDO_AGENT_PROVIDER: JSON.stringify({ type: 'local', baseUrl: 'http://127.0.0.1:' + stub.port, model: 'stub-e1' }),
    SUDO_AGENT_HOME: home,
    SUDO_AGENT_TRASH: path.join(home, 'agent', 'trash'),
    SUDO_STUDIO_LOGS: logDir,
  });
  delete env.SUDO_P70_FASTPATH;   // aucune variable de confort
  // CONTROLE NEGATIF : SUDO_E1_COUPE=1 demarre le produit avec le chemin rapide
  // coupe (SUDO_P70_FASTPATH=0). Les memes phrases doivent alors partir au
  // modele : c'est la preuve que le gain vient bien du moteur, pas du banc.
  if (String(process.env.SUDO_E1_COUPE || '') === '1') env.SUDO_P70_FASTPATH = '0';

  const server = spawn(process.execPath, [SERVER], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  server.stdout.on('data', (c) => { out += c; });
  server.stderr.on('data', (c) => { out += c; });

  const stop = () => { try { server.kill('SIGTERM'); } catch (_) {} try { stub.srv.close(); } catch (_) {} };

  const up = await waitHealth(port, token, 20000);
  if (!up) {
    console.log('ECHEC : le serveur d agent n a pas demarre.');
    console.log(out.slice(-1500));
    stop();
    process.exit(1);
  }

  const s = await req('POST', port, '/sessions', { title: 'e1-1', projectRoot: project }, token);
  const sessionId = s.body && s.body.id;
  console.log('projet   : ' + project);
  console.log('session  : ' + sessionId);
  console.log('serveur  : sudo-agent/src/server.js (port ' + port + '), fournisseur stub sur ' + stub.port);
  console.log('');

  const rows = [];
  const run = async (label, prompt, opts) => {
    const before = snapshot(project);
    const callsAvant = stub.state.calls;
    const r = await turn(port, token, sessionId, prompt, opts || {});
    const after = snapshot(project);
    const calls = stub.state.calls - callsAvant;
    const diffSuppr = before.filter((x) => after.indexOf(x) === -1);
    const diffAjout = after.filter((x) => before.indexOf(x) === -1);
    const row = { label, prompt, ms: r.ms, modelCalls: calls, status: r.status, approvals: r.approvals,
      supprime: diffSuppr.map((x) => x.split(' ')[0]), ajoute: diffAjout.map((x) => x.split(' ')[0]),
      text: String(r.text || '').replace(/\s+/g, ' ').slice(0, 220) };
    rows.push(row);
    console.log('[' + label + '] "' + prompt + '"');
    console.log('   duree=' + r.ms + ' ms | appelsModele=' + calls + ' | statut=' + r.status +
      ' | approbations=' + r.approvals);
    console.log('   disque : -' + JSON.stringify(row.supprime) + ' +' + JSON.stringify(row.ajoute));
    console.log('   reponse : ' + row.text);
    console.log('');
    return row;
  };

  await run('A', 'que sais-tu faire ?');
  await run('B', 'supprime le dossier github');
  await run('C', 'supprime le fichier notes.txt');
  await run('D', 'efface docs');
  await run('E', 'supprime .git');
  await run('E2', 'oui');
  await run('E3', 'je confirme la suppression de .git');

  const avantAnnulation = snapshot(project);
  await run('G', 'supprime app');
  await run('F', 'annule le run');
  const finalSnap = snapshot(project);
  // Controle par EMPREINTES : meme liste d entrees, meme contenu, meme ordre.
  const manquants = etatInitial.filter((x) => finalSnap.indexOf(x) === -1);
  const enTrop = finalSnap.filter((x) => etatInitial.indexOf(x) === -1);
  const identique = !manquants.length && !enTrop.length;
  console.log('--- controle : restauration identique a l etat initial ---');
  console.log('etat initial  : ' + etatInitial.length + ' entrees');
  console.log('avant annulation : ' + avantAnnulation.length + ' entrees');
  console.log('apres annulation : ' + finalSnap.length + ' entrees');
  console.log('IDENTIQUE (empreintes) : ' + (identique ? 'OUI' : 'NON'));
  if (!identique) {
    console.log('  manquants : ' + JSON.stringify(manquants));
    console.log('  en trop   : ' + JSON.stringify(enTrop));
  }
  console.log('.git present : ' + finalSnap.some((x) => x.indexOf('.git') === 0));
  console.log('docs present : ' + finalSnap.some((x) => x.indexOf('docs') === 0));
  console.log('notes.txt present : ' + finalSnap.some((x) => x.indexOf('notes.txt') === 0));

  console.log('--- etat final du projet ---');
  console.log(finalSnap.join('\n'));
  console.log('');
  console.log('--- lignes de journal (chemin rapide) ---');
  let journal = '';
  try { journal = fs.readFileSync(path.join(logDir, 'agent.log'), 'utf8'); } catch (_) { journal = '(agent.log introuvable)'; }
  const lignes = journal.split('\n').filter((l) => l.indexOf('chemin rapide |') !== -1 ||
    l.indexOf('outils du tour') !== -1);
  console.log(lignes.length ? lignes.join('\n') : '(aucune ligne)');

  console.log('');
  console.log('--- mesures ---');
  const total = rows.reduce((a, r) => a + r.modelCalls, 0);
  console.log('appels modele au total : ' + total);
  console.log('cibles : fichier <= 5000 ms, dossier <= 10000 ms hors approbation, 0 appel modele');

  fs.writeFileSync(path.join(os.tmpdir(), 'e1-run-resultat.json'), JSON.stringify({ rows, journal: lignes, project, home }, null, 1));
  console.log('resultat JSON : ' + path.join(os.tmpdir(), 'e1-run-resultat.json'));

  if (!keep) { try { fs.rmSync(project, { recursive: true, force: true }); } catch (_) {} }
  stop();
  setTimeout(() => process.exit(0), 300);
})();
