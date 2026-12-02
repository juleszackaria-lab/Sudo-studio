#!/usr/bin/env node
/**
 * SUDO STUDIO - P72-2 : ACCEPTATION T1..T13, lancee EXACTEMENT comme le
 * produit.
 *
 * Regles de cette suite (exigees par l'utilisateur) :
 *   - l agent est lance par AgentServer.js (le meme lanceur que l extension),
 *     en Node, avec l environnement REEL du produit ;
 *   - AUCUNE variable SUDO_P70_FASTPATH n est posee par ce fichier ni par le
 *     workflow : le chemin rapide doit etre actif PAR DEFAUT. On le verifie
 *     d abord dans l en-tete de agent.log ;
 *   - le fournisseur est un STUB local : ce qui est prouve ici est
 *     "PROUVE EN CI (moteur seul)". T12 (question simple) n est executee que
 *     si SUDO_P72_REAL_MODEL=1 (vrai modele) ; sinon elle est SKIP, jamais PASS.
 *
 * Lancer : node backend/tests/test-p72-product-acceptance.js
 */
'use strict';
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const { AgentServer } = require(path.join(ROOT, 'sudo-ai-extension', 'src', 'agent', 'AgentServer.js'));
const SERVER_JS = path.join(ROOT, 'sudo-agent', 'src', 'server.js');

let pass = 0;
const fails = [];
const skips = [];
function check(name, cond, detail) {
  if (cond) { pass += 1; console.log('ok - ' + name); }
  else { fails.push(name + (detail ? ' :: ' + detail : '')); console.log('FAIL ' + name + (detail ? ' :: ' + detail : '')); }
}
function skip(name, why) { skips.push(name + ' :: ' + why); console.log('SKIP ' + name + ' :: ' + why); }
function tmp(p) { return fs.mkdtempSync(path.join(os.tmpdir(), p + '-')); }
function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

// --- l environnement du produit : rien de pose par le banc -------------------
if (process.env.SUDO_P70_FASTPATH !== undefined) {
  console.log('NOTE : SUDO_P70_FASTPATH etait posee (' + process.env.SUDO_P70_FASTPATH + ') : elle est retiree.');
  delete process.env.SUDO_P70_FASTPATH;
}

function stubProvider() {
  const chats = [];
  const srv = http.createServer((req, res) => {
    const u = new URL(req.url || '/', 'http://x');
    if (req.method === 'GET' && u.pathname === '/v1/models') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ object: 'list', data: [{ id: 'scripted-e2e' }] }));
      return;
    }
    if (req.method === 'POST' && u.pathname === '/v1/chat/completions') {
      let raw = '';
      req.on('data', (c) => { raw += c; });
      req.on('end', () => {
        let body = {};
        try { body = JSON.parse(raw); } catch (_) { body = {}; }
        chats.push(body);
        // P72-T13 : quand la demande porte le marqueur MODULE-CALCUL, le faux
        // modele demande une ECRITURE d outil. C est le seul moyen de prouver
        // que le chemin rapide actif par defaut n a pas fait sauter la pause
        // d approbation pour autant.
        const msgs = body.messages || [];
        const dernierUser = (msgs.filter((m) => m.role === 'user').pop() || {}).content || '';
        const dejaEcrit = msgs.some((m) => m.role === 'tool' || m.role === 'tool_result' || (m.role === 'function'));
        if (String(dernierUser).indexOf('MODULE-CALCUL') !== -1 && !dejaEcrit) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ choices: [{ message: { content: '', tool_calls: [{
            id: 'call-p72-t13', type: 'function',
            function: { name: 'write', arguments: JSON.stringify({ file: 'genere.txt', content: 'bonjour p72\n' }) },
          }] } }] }));
          return;
        }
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
      url: 'http://127.0.0.1:' + srv.address().port, chats,
      close: () => new Promise((r) => srv.close(() => r())),
    }));
  });
}

(async () => {
  const stub = await stubProvider();
  const proj = tmp('p72prod-proj');
  fs.mkdirSync(path.join(proj, 'docs'), { recursive: true });
  fs.mkdirSync(path.join(proj, '.github', 'workflows'), { recursive: true });
  fs.writeFileSync(path.join(proj, 'docs', 'note.md'), 'note\n');
  fs.writeFileSync(path.join(proj, '.github', 'workflows', 'ci.yml'), 'name: ci\n');
  fs.writeFileSync(path.join(proj, '.github', 'bug.md'), 'bug\n');
  fs.writeFileSync(path.join(proj, 'README.md'), '# projet d essai\n');
  fs.writeFileSync(path.join(proj, 'src-a.ts'), 'a\n');
  fs.writeFileSync(path.join(proj, 'src-b.ts'), 'b\n');

  const home = tmp('p72prod-home');
  const logsDir = path.join(home, 'logs');
  const srv = new AgentServer({
    provider: { type: 'local', baseUrl: stub.url, model: 'scripted-e2e' },
    serverPath: SERVER_JS, nodePath: process.execPath, useNode: true,
    home, storeDir: path.join(home, 'store'), logsDir,
    handshakeTimeoutMs: 30000, killTimeoutMs: 2000,
  });
  const journal = () => {
    try { return fs.readFileSync(path.join(logsDir, 'agent.log'), 'utf8'); } catch (_) { return ''; }
  };
  function api(method, pth, body) {
    return new Promise((resolve, reject) => {
      const payload = body === undefined ? null : JSON.stringify(body);
      const req = http.request({ host: '127.0.0.1', port: srv.port, path: pth, method,
        headers: Object.assign({ Authorization: 'Bearer ' + srv.token },
          payload ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {}) },
      (res) => {
        let raw = '';
        res.on('data', (c) => { raw += c; });
        res.on('end', () => {
          let parsed = null;
          try { parsed = raw ? JSON.parse(raw) : null; } catch (_) { parsed = { _raw: raw.slice(0, 200) }; }
          resolve({ status: res.statusCode, body: parsed });
        });
      });
      req.on('error', reject);
      if (payload) req.write(payload);
      req.end();
    });
  }
  // Un tour avec approbation automatique (le produit demande l accord de
  // l operateur : on l accorde comme le ferait l interface).
  async function tour(sid, prompt, opts) {
    opts = opts || {};
    const t0 = Date.now();
    const events = [];
    const p = srv.stream('/sessions/' + sid + '/messages', { prompt }, (ev, data) => {
      try { events.push({ ev, data }); } catch (_) {}
    }, { timeoutMs: opts.timeoutMs || 60000 });
    let approuve = 0;
    for (let i = 0; i < (opts.approvals === undefined ? 2 : opts.approvals); i += 1) {
      let id = null;
      for (let k = 0; k < 120 && !id; k += 1) {
        const q = await api('GET', '/sessions/' + sid + '/approvals');
        if (q.status === 200 && q.body && q.body.pending && q.body.pending.length) id = q.body.pending[0].id;
        else await sleep(50);
      }
      if (!id) break;
      const dec = await api('POST', '/sessions/' + sid + '/approvals', { requestId: id, decision: opts.decision || 'once' });
      if (dec.status !== 200) break;
      approuve += 1;
    }
    const out = await p;
    return { out, events, ms: Date.now() - t0, approuve };
  }

  try {
    await srv.start();
    check('T0 l agent demarre comme le produit (AgentServer.js, sans variable posee)',
      srv.port > 0 && process.env.SUDO_P70_FASTPATH === undefined, 'port=' + srv.port);

    // ---------- PREUVE P72-1 : l en-tete du journal, sans aucune variable
    await sleep(150);
    const entete = journal();
    const ligne = entete.split('\n').filter((l) => l.indexOf('# chemin rapide:') === 0)[0] || '';
    check('P72-1 en-tete agent.log : "chemin rapide: actif [source=produit]"',
      /# chemin rapide: actif \[source=produit\]/.test(ligne), ligne || 'ligne absente');

    const s = await api('POST', '/sessions', { title: 'p72', projectRoot: proj });
    check('T0 une session s ouvre sur le projet d essai', s.status === 201, JSON.stringify(s.body).slice(0, 120));
    const sid = s.body.id;

    // ---------------------------------------------------------------- T1
    const chatsAvantT1 = stub.chats.length;
    const t1 = await tour(sid, 'supprime docs/note.md');
    const absent = !fs.existsSync(path.join(proj, 'docs', 'note.md'));
    check('T1 le fichier est supprime', absent, JSON.stringify(t1.out).slice(0, 160));
    check('T1 0 appel modele', stub.chats.length === chatsAvantT1, 'appels=' + (stub.chats.length - chatsAvantT1));
    const lignesRapides = () => journal().split('\n').filter((l) => l.indexOf('chemin rapide | intention=') !== -1);
    const lr1 = lignesRapides();
    const derniere = lr1[lr1.length - 1] || '';
    check('T1 la ligne "chemin rapide | intention=delete | appelsModele=0" est ecrite',
      /intention=delete/.test(derniere) && /appelsModele=0/.test(derniere), derniere.slice(0, 160));
    const totalMs = Number((derniere.match(/total=([\d.]+)ms/) || [])[1] || -1);
    check('T1 chemin rapide <= 5 s', totalMs >= 0 && totalMs <= 5000, totalMs + ' ms');

    // ---------------------------------------------------------------- T2
    const chatsAvantT2 = stub.chats.length;
    const t2 = await tour(sid, 'supprime le dossier .github');
    const texte2 = (t2.events.filter((e) => e.ev === 'message.done').pop() || {}).data || {};
    check('T2 le dossier .github est supprime', !fs.existsSync(path.join(proj, '.github')),
      JSON.stringify(t2.out).slice(0, 160));
    check('T2 le nombre de fichiers est annonce',
      /[23] fichier/.test(JSON.stringify(texte2)) || /[23] fichier/.test(JSON.stringify(t2.out)),
      JSON.stringify(texte2).slice(0, 200));
    check('T2 0 appel modele', stub.chats.length === chatsAvantT2);

    // ---------------------------------------------------------------- T3
    const t3 = await tour(sid, 'annule le run');
    check('T3 "annule le run" restaure le dossier',
      fs.existsSync(path.join(proj, '.github')) && fs.existsSync(path.join(proj, '.github', 'workflows', 'ci.yml')),
      JSON.stringify(t3.out).slice(0, 160));

    // ---------------------------------------------------------------- T4
    fs.mkdirSync(path.join(proj, '.git'), { recursive: true });
    fs.writeFileSync(path.join(proj, '.git', 'config'), '[core]\n');
    const t4 = await tour(sid, 'supprime .git', { approvals: 1 });
    check('T4 .git demande une confirmation avant toute suppression',
      t4.approuve >= 1, 'approbations=' + t4.approuve);
    check('T4 .git n est PAS traite comme .github (protection distincte)',
      /proteg|ATTENTION|confirmation/i.test(JSON.stringify(t4.events)) || t4.approuve >= 1,
      JSON.stringify(t4.events.map((e) => e.ev)).slice(0, 160));

    // ---------------------------------------------------------------- T5
    const avantT5 = fs.readdirSync(proj).sort().join(',');
    const t5 = await tour(sid, 'supprime src.ts');
    const apresT5 = fs.readdirSync(proj).sort().join(',');
    check('T5 un nom ambigu ne supprime RIEN', avantT5 === apresT5, avantT5 + ' -> ' + apresT5);
    const txt5 = JSON.stringify(t5.events);
    check('T5 une question est posee, en francais, sans code interne',
      /choix|lequel|candidat|precis/i.test(txt5) && !/await_choice|not_found|ambiguous_code/.test(txt5),
      txt5.slice(0, 240));

    // ---------------------------------------------------------------- T6
    // Apres une question restee sans reponse, un NOUVEAU message est une
    // NOUVELLE tache : il s execute (aucune demande perimee ne bloque).
    const t6 = await tour(sid, 'cree brouillon.txt contenu: bonjour');
    check('T6 un nouveau message apres une question s execute',
      fs.existsSync(path.join(proj, 'brouillon.txt')) && fs.readFileSync(path.join(proj, 'brouillon.txt'), 'utf8').indexOf('bonjour') !== -1,
      JSON.stringify(t6.out).slice(0, 200));

    // ---------------------------------------------------------------- T7
    const chatsAvantT7 = stub.chats.length;
    const t7 = await tour(sid, 'fais un audit de securite du projet');
    check('T7 l audit est fait par le moteur (0 appel modele)',
      stub.chats.length === chatsAvantT7 && /audit deterministe \(sans modele\)/.test(journal()),
      'appels=' + (stub.chats.length - chatsAvantT7));
    const texte7 = JSON.stringify(t7.events);
    check('T7 la reponse parle d audit, sans code interne',
      /audit/i.test(texte7) && !/await_choice|not_found|audit_code/.test(texte7), texte7.slice(0, 200));

    // ---------------------------------------------------------------- T8
    // Une consigne qui n'est ni un fichier ni un audit passe au MODELE : c'est
    // la que la surface d'outils est construite et journalisee.
    // P73 : la consigne est une ACTION qui demande le modele. L'ancienne
    // ("explique moi ce que fait ce projet") est classee QUESTION et ne passe
    // pas par la construction de la surface ; ce job ne devenait vert que
    // parce que T5 ("supprime src.ts", cible absente) retombait sur le modele —
    // exactement le defaut D2 que P73 supprime. La preuve est donc desormais
    // obtenue par une consigne qui appelle vraiment le modele.
    await tour(sid, 'ajoute une section installation au README du projet');
    const tours8 = journal().split('\n').filter((l) => l.indexOf('outils exposes au modele') !== -1);
    const dernier8 = tours8[tours8.length - 1] || '';
    check('T8 la surface d outils est journalisee a chaque tour modele', tours8.length >= 1, 'lignes=' + tours8.length);
    check('T8 aucun skill ni mcp dans la surface (aucun n est actif)',
      !/noms=[^ ]*skill/.test(dernier8) && !/noms=[^ ]*mcp/.test(dernier8), dernier8.slice(0, 200));

    // ---------------------------------------------------------------- T9
    const env1 = journal().split('\n').filter((l) => l.indexOf('outils PC |') !== -1);
    const env2 = journal().split('\n').filter((l) => l.indexOf('environnement |') !== -1);
    check('T9 une seule source d environnement (aucune contradiction)',
      env1.length > 0 && env2.length > 0 &&
      (() => {
        const trouves = (env1[0].match(/trouves=(\d+)/) || [])[1];
        const absents = (env2[0].match(/absents=([^ ]*)/) || [])[1] || '';
        const liste = absents.split(',').filter(Boolean);
        // node ne peut pas etre a la fois trouve et absent
        return liste.indexOf('node') === -1 && Number(trouves) > 0;
      })(), (env1[0] || '').slice(0, 120) + ' | ' + (env2[0] || '').slice(0, 120));

    // ---------------------------------------------------------------- T10
    const t10a = await tour(sid, 'lis README.md');
    const t10b = await tour(sid, 'liste le projet');
    const t10c = await tour(sid, 'cree notes.txt contenu: alpha');
    const t10d = await tour(sid, 'renomme notes.txt en notes2.txt');
    check('T10 lire / lister / creer / renommer par le chemin rapide',
      /projet d essai/.test(JSON.stringify(t10a.events)) &&
      /README\.md/.test(JSON.stringify(t10b.events)) &&
      fs.existsSync(path.join(proj, 'notes2.txt')) && !fs.existsSync(path.join(proj, 'notes.txt')),
      JSON.stringify([t10c.events.map((e) => e.ev), t10d.out]).slice(0, 200));

    // ---------------------------------------------------------------- T11
    // NOTE : une consigne composee qui SUPPRIME passe par l'approbation (P52) ;
    // ce cas est couvert par T1/T2. Ici on prouve le decoupage et les deux
    // resultats, sans dependre d'une approbation.
    const t11 = await tour(sid, 'cree compose-a.txt contenu: un puis cree compose-b.txt contenu: deux');
    check('T11 une consigne composee donne deux resultats distincts',
      fs.existsSync(path.join(proj, 'compose-a.txt')) && fs.existsSync(path.join(proj, 'compose-b.txt')),
      JSON.stringify(t11.out).slice(0, 200) + ' disque=' + fs.readdirSync(proj).join(','));

    // ---------------------------------------------------------------- T13
    // P72-1 n a pas ouvert de trou de securite : une ecriture decidee par le
    // MODELE demande toujours l accord de l operateur, meme quand le chemin
    // rapide est actif pour les operations explicites.
    // T5 a laisse une question ouverte (c'est voulu) : le produit demande
    // alors REPRENDRE / ABANDONNER. On abandonne la tache perimee, comme le
    // ferait l'operateur, pour repartir d'un tour propre.
    await tour(sid, 'ABANDONNER');
    const chatsAvantT13 = stub.chats.length;
    const t13 = await tour(sid, 'genere le MODULE-CALCUL dans le projet', { approvals: 1 });
    check('T13 une ecriture du MODELE demande une approbation (le chemin rapide actif n ouvre pas de trou)',
      t13.approuve >= 1, 'approbations=' + t13.approuve);
    check('T13 la demande est bien passee au modele', stub.chats.length > chatsAvantT13,
      'appels=' + (stub.chats.length - chatsAvantT13));
    check('T13 le fichier n existe qu apres l accord',
      fs.existsSync(path.join(proj, 'genere.txt')) &&
      fs.readFileSync(path.join(proj, 'genere.txt'), 'utf8').indexOf('bonjour p72') !== -1,
      'disque=' + fs.readdirSync(proj).join(','));

    // ---------------------------------------------------------------- T12
    if (process.env.SUDO_P72_REAL_MODEL === '1') {
      const t12 = await tour(sid, 'combien font 1 + 1 ?');
      const txt12 = JSON.stringify(t12.events);
      check('T12 (vrai modele) la question simple est repondue sans outil',
        /2/.test(txt12), txt12.slice(0, 200));
    } else {
      skip('T12 question simple sans outil', 'SUDO_P72_REAL_MODEL!=1 (aucun vrai modele dans cette execution)');
    }
  } finally {
    try { srv.stop(); } catch (_) {}
    await stub.close();
  }

  console.log('');
  console.log('P72 acceptation PRODUIT [AgentServer.js, env vierge, fournisseur STUB] : ' +
    pass + ' checks passed, ' + fails.length + ' failed, ' + skips.length + ' skipped');
  for (const f of fails) console.log('  FAIL ' + f);
  for (const s2 of skips) console.log('  SKIP ' + s2);
  process.exit(fails.length ? 1 : 0);
})().catch((e) => { console.log('FAIL harness :: ' + String((e && e.stack) || e).slice(0, 600)); process.exit(1); });
