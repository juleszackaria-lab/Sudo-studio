// R4 - preuves executees par le chemin du PRODUIT (server.js reel, SSE reel,
// fournisseur bouchonne en local). Usage : node docs/R4-PREUVES.js <scenario>
//   p1 : un tour laisse des taches ouvertes (PARTIEL), le message suivant doit demarrer vite.
'use strict';
const { spawn } = require('child_process');
const crypto = require('crypto');
const fs = require('fs'); const http = require('http'); const os = require('os'); const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const OUT = fs.mkdtempSync(path.join(os.tmpdir(), 'r4-'));
const TOKEN = crypto.randomBytes(32).toString('hex');
const scenario = process.argv[2] || 'p1';

// Fournisseur bouchonne : chaque requete de chat renvoie le scenario demande.
// `reponse(prompt, n)` renvoie { content, tool_calls } ; n = numero d'appel.
let reponse = () => ({ content: 'ok.', tool_calls: undefined });
let nAppels = 0;
const stub = http.createServer((req, res) => {
  if (req.method === 'GET' && req.url === '/v1/models') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ data: [{ id: 'scripted-r4' }] }));
  }
  if (req.method === 'POST' && req.url === '/v1/chat/completions') {
    let b = ''; req.on('data', (c) => { b += c; });
    req.on('end', () => {
      nAppels++;
      let body = {}; try { body = JSON.parse(b); } catch (_) {}
      dernierCorps = body;
      const msgs = body.messages || [];
      const dernier = [...msgs].reverse().find((m) => m.role === 'user');
      const r = reponse(dernier ? String(dernier.content || '') : '', nAppels) || { content: 'ok.' };
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { content: r.content || '', tool_calls: r.tool_calls } }] }));
    });
    return;
  }
  res.writeHead(404); res.end('{}');
});

function api(port, method, p, body) {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? null : JSON.stringify(body);
    const req = http.request({ host: '127.0.0.1', port, path: p, method, timeout: 30000,
      headers: Object.assign({ Authorization: 'Bearer ' + TOKEN }, payload ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {}) },
      (res) => { let raw = ''; res.on('data', (c) => { raw += c; });
        res.on('end', () => { let b = null; try { b = raw ? JSON.parse(raw) : null; } catch (_) { b = { _raw: raw.slice(0, 200) }; } resolve({ status: res.statusCode, body: b }); }); });
    req.on('error', reject);
    if (payload) req.write(payload); req.end();
  });
}

// SSE : renvoie { status, reason, premierEvenementMs, evenements } au turn.done.
function tour(port, p, prompt) {
  return new Promise((resolve, reject) => {
    const t0 = Date.now();
    const payload = JSON.stringify({ prompt });
    const req = http.request({ host: '127.0.0.1', port, path: p, method: 'POST', timeout: 90000,
      headers: { Authorization: 'Bearer ' + TOKEN, 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload), Accept: 'text/event-stream' } },
      (res) => {
        let buf = '', cur = 'message'; const ev = []; let premier = null;
        res.on('data', (chunk) => {
          buf += chunk.toString('utf8');
          let i;
          while ((i = buf.indexOf('\n')) !== -1) {
            const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
            if (!line) continue;
            if (line.indexOf('event:') === 0) { cur = line.slice(6).trim() || 'message'; continue; }
            if (line.indexOf('data:') !== 0) continue;
            let o = null; try { o = JSON.parse(line.slice(5).trim()); } catch (_) { continue; }
            if (premier === null) premier = Date.now() - t0;
            ev.push(cur);
            if (process.env.R4_DEBUG) console.error('   [sse] ' + cur + ' ' + JSON.stringify(o).slice(0, 160));
            if (cur === 'turn.done') { try { res.destroy(); } catch (_) {} resolve({ status: o.status, reason: o.reason, premierEvenementMs: premier, evenements: ev, brut: o }); return; }
            cur = 'message';
          }
        });
        res.on('end', () => reject(new Error('flux termine sans turn.done | ' + ev.join(','))));
        res.on('error', reject);
      });
    req.on('error', reject); req.write(payload); req.end();
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function demarrer(proj) {
  const child = spawn('node', [path.join(ROOT, 'sudo-agent/src/server.js')], {
    env: Object.assign({}, process.env, {
      SUDO_AGENT_TOKEN: TOKEN, SUDO_AGENT_PORT: '0',
      SUDO_AGENT_PROVIDER: JSON.stringify({ type: 'local', baseUrl: 'http://127.0.0.1:' + stub.address().port, model: 'scripted-r4' }),
      SUDO_STUDIO_HOME: path.join(OUT, 'home'), SUDO_AGENT_STORE: path.join(OUT, 'store'), SUDO_STUDIO_LOGS: path.join(OUT, 'logs'),
      SUDO_P70_FASTPATH: '',
    }), stdio: ['ignore', 'pipe', 'pipe'] });
  const hs = await new Promise((resolve) => {
    let out = '';
    const to = setTimeout(() => resolve(null), 20000);
    child.stdout.on('data', (c) => { out += c; const nl = out.indexOf('\n'); if (nl !== -1) { clearTimeout(to); resolve(out.slice(0, nl)); } });
    child.on('exit', (code) => { clearTimeout(to); resolve('EXIT:' + code); });
  });
  const port = JSON.parse(hs.trim()).port;
  return { child, port };
}

function journal() {
  try { return fs.readFileSync(path.join(OUT, 'logs', 'agent.jsonl'), 'utf8').trim().split('\n').map((l) => { try { return JSON.parse(l); } catch (_) { return null; } }).filter(Boolean); }
  catch (_) { return []; }
}

async function scenarioP1() {
  stub.listen(0, '127.0.0.1');
  await new Promise((r) => setTimeout(r, 50));
  const proj = path.join(OUT, 'projet'); fs.mkdirSync(proj, { recursive: true });
  fs.writeFileSync(path.join(proj, 'README.md'), '# demo\n');
  const { child, port } = await demarrer(proj);
  const s = await api(port, 'POST', '/sessions', { title: 'r4-p1', projectRoot: proj });
  const sid = s.body.id || (s.body.session && s.body.session.id);
  console.log('session ' + sid);

  // Tour 1 : plan a 3 etapes, le modele repond sans jamais finir -> PARTIEL, taches ouvertes.
  reponse = () => ({ content: 'je commence.' });
  const t1 = await tour(port, '/sessions/' + sid + '/messages',
    'Implemente une petite calculatrice en 3 etapes :\n- ajoute la fonction addition dans calc.js\n- ajoute la fonction soustraction dans calc.js\n- ecris la fonction multiplication dans calc.js');
  console.log('TOUR 1 -> status=' + t1.status + ' reason=' + JSON.stringify(t1.reason));

  // Tour 2 : un NOUVEAU message, une demande d'action, meme avec taches ouvertes.
  reponse = (prompt) => {
    if (/module de calcul/.test(prompt)) return { content: 'fait.', tool_calls: undefined };
    return { content: 'ok.' };
  };
  const avant = nAppels;
  const t0 = Date.now();
  const t2 = await tour(port, '/sessions/' + sid + '/messages', 'ajoute un module de calcul au projet');
  const delai = t2.premierEvenementMs;
  console.log('TOUR 2 -> status=' + t2.status + ' reason=' + JSON.stringify(t2.reason) +
    ' | premier evenement apres ' + delai + ' ms | appels modele pour ce tour=' + (nAppels - avant));
  console.log('   evenements : ' + [...new Set(t2.evenements)].join(', '));
  const j = journal();
  const jt = j.filter((e) => /choix|mise de cote|mises de cote|turn start|turn done|intention classee/.test(e.msg || ''));
  console.log('journal (extrait) :');
  for (const e of jt.slice(-8)) console.log('   ' + e.msg + ' ' + JSON.stringify(e.fields || {}).slice(0, 140));
  const bloque = j.some((e) => e.msg === 'choix demande');
  console.log('choix demande (bloquant) present ? ' + bloque);
  try { child.kill('SIGKILL'); } catch (_) {}
  try { stub.close(); } catch (_) {}
  process.exit(0);
}


async function scenarioP3() {
  stub.listen(0, '127.0.0.1');
  await new Promise((r) => setTimeout(r, 50));
  const proj = path.join(OUT, 'projet'); fs.mkdirSync(proj, { recursive: true });
  fs.writeFileSync(path.join(proj, 'README.md'), '# scanner num\n');
  const { child, port } = await demarrer(proj);
  const s = await api(port, 'POST', '/sessions', { title: 'r4-p3', projectRoot: proj });
  const sid = s.body.id || (s.body.session && s.body.session.id);
  const cdc = 'Ta mission est de concevoir et developper une application mobile de gestion de stock pour une petite boutique. ' +
    'Elle doit permettre d ajouter des articles avec un nom, un prix et une quantite. ' +
    'Elle doit permettre de modifier et de supprimer un article existant. ' +
    'Elle doit afficher la liste des articles triee par nom et signaler les stocks faibles. ' +
    'Elle doit sauvegarder les donnees localement dans un fichier JSON. ' +
    'Ajoute une page d accueil claire et des messages d erreur en francais. ' +
    'Teste chaque fonction avec des exemples simples et verifie que les fichiers sont coherents. ' +
    'Explique a la fin ce qui a ete fait et ce qui reste a faire. ' +
    'Ecris le code dans un dossier src et les tests dans un dossier test. ' +
    'Ne modifie aucun fichier existant du projet sans le signaler. ' +
    'Utilise le langage Dart avec le framework Flutter pour rester simple. ' +
    'Prevois un README qui explique comment lancer l application. ' +
    'Garde un style de code lisible avec des noms de variables en francais. ' +
    'Fais attention aux erreurs de saisie des utilisateurs et refuse les prix negatifs. ' +
    'Chaque article doit avoir un identifiant unique genere automatiquement a la creation. ' +
    'Le stock faible correspond a une quantite inferieure ou egale a un seuil que l utilisateur peut regler. ' +
    'La liste doit pouvoir etre filtree par nom pour retrouver rapidement un article dans la boutique. ' +
    'Les donnees doivent etre relues au demarrage de l application puis reecrites a chaque modification. ' +
    'Si le fichier JSON est absent ou corrompu, l application doit repartir d une liste vide sans planter. ' +
    'Le code doit etre separe en modules simples : un module pour le stockage, un pour la logique metier et un pour l affichage. ' +
    'Chaque module doit rester court et contenir des commentaires en francais expliquant son role. ' +
    'Les tests doivent couvrir l ajout, la modification, la suppression, le filtrage et le refus des prix negatifs. ' +
    'Ne cree aucune dependance externe inutile et privilegie la bibliotheque standard du langage. ' +
    'Le README doit indiquer les commandes exactes pour installer, lancer et tester le projet sur un poste vierge. ' +
    'Termine par un resume honnete : ce qui fonctionne, ce qui n a pas pu etre verifie et les limites connues du projet. ' +
    'Pour chaque fichier cree, indique son role en une phrase et verifie qu il existe bien sur le disque avant de passer a la suite. ' +
    'Chaque fonction doit etre documentee brievement dans le code.';
  const mots = cdc.split(/\s+/).length;
  console.log('gros prompt : ' + mots + ' mots');
  reponse = (prompt, n) => file.shift() || { content: 'ok.' };
  const avant = nAppels;
  const t1 = await tour(port, '/sessions/' + sid + '/messages', cdc);
  console.log('TOUR 1 (cahier des charges) -> status=' + t1.status + ' reason=' + JSON.stringify(t1.reason) +
    ' | appels modele=' + (nAppels - avant) + ' | fichiers crees=' + fs.readdirSync(proj).join(','));
  const sess1 = await api(port, 'GET', '/sessions/' + sid);
  const dernier = ((sess1.body && sess1.body.messages) || []).slice(-1)[0];
  console.log('message affiche :\n' + String(dernier && dernier.content).split('\n').slice(0, 16).map((l) => '   ' + l).join('\n'));
  // Tour 2 : validation -> le plan moteur est ensemence avec les etapes proposees.
  const avant2 = nAppels;
  // Le modele simule ecrit reellement un fichier par etape, puis declare l'etape finie.
  file = [];
  for (let i = 1; i <= 10; i++) { file.push(aAppelOutil('write', { file: 'etape' + String(i).padStart(2, '0') + '.txt', content: 'E' + i + '\\n' })); file.push(aAppelOutil('done', { summary: 'etape ' + i + ' faite' })); }
  // Approbateur de fond : chaque ecriture demandee est acceptee une fois (operateur simule).
  let fini2 = false;
  const fond2 = (async () => {
    while (!fini2) {
      const q = await api(port, 'GET', '/sessions/' + sid + '/approvals');
      if (q.status === 200 && q.body && q.body.pending && q.body.pending.length) {
        await api(port, 'POST', '/sessions/' + sid + '/approvals', { requestId: q.body.pending[0].id, decision: 'once' });
      }
      await sleep(20);
    }
  })();
  const t2 = await tour(port, '/sessions/' + sid + '/messages', 'valide');
  fini2 = true; await fond2;
  const crees = fs.readdirSync(proj).filter((f) => /^etape\d+\.txt$/.test(f));
  console.log('fichiers etape crees : ' + crees.length + '/10 (' + crees.join(', ') + ')');
  console.log('TOUR 2 (valide) -> status=' + t2.status + ' | appels modele=' + (nAppels - avant2));
  const j = journal();
  console.log('journal (extrait) :');
  for (const e of j.filter((e) => /cahier des charges|route intention|chemin rapide|plan propose|plan valide|plan moteur|turn done/.test(e.msg || '')).slice(-9))
    console.log('   ' + e.msg + ' ' + JSON.stringify(e.fields || {}).slice(0, 150));
  try { child.kill('SIGKILL'); } catch (_) {}
  try { stub.close(); } catch (_) {}
  process.exit(0);
}


// File de reponses scriptees : chaque appel modele depile une etape.
let file = [];
const aAppelOutil = (nom, args) => ({ content: '', tool_calls: [{ id: 'c' + Math.random().toString(36).slice(2, 8), type: 'function', function: { name: nom, arguments: JSON.stringify(args) } }] });

function outilsDuTour(msgs) {
  return msgs.filter((m) => m.role === 'tool').map((m) => String(m.content || ''));
}

async function attendreApprobation(port, sid, decision) {
  for (let i = 0; i < 400; i++) {
    const q = await api(port, 'GET', '/sessions/' + sid + '/approvals');
    if (q.status === 200 && q.body && q.body.pending && q.body.pending.length) {
      const req = q.body.pending[0];
      const dec = await api(port, 'POST', '/sessions/' + sid + '/approvals', { requestId: req.id, decision: decision });
      return { req, dec };
    }
    await sleep(25);
  }
  return null;
}

async function scenarioP2() {
  stub.listen(0, '127.0.0.1');
  await new Promise((r) => setTimeout(r, 50));
  const proj = path.join(OUT, 'projet'); fs.mkdirSync(path.join(proj, 'src'), { recursive: true });
  fs.writeFileSync(path.join(proj, 'src', 'app.js'), 'const titre = 1;\n');
  fs.mkdirSync(path.join(proj, 'node_modules', 'pkg'), { recursive: true });
  fs.writeFileSync(path.join(proj, 'node_modules', 'pkg', 'index.js'), 'export const x = 1;\n');
  const { child, port } = await demarrer(proj);
  let sidCourant = null;
  reponse = (prompt, n) => { const e = file.shift(); if (process.env.R4_DEBUG) console.error('   [stub] appel ' + n + ' -> ' + (e && e.tool_calls ? e.tool_calls[0].function.name : 'texte') + ' | reste ' + file.length + ' | dernier message: ' + String(prompt).slice(0, 60)); return e || { content: 'ok.' }; };

  async function nouvelleSession(titre) {
    const r = await api(port, 'POST', '/sessions', { title: titre, projectRoot: proj });
    return r.body.id || (r.body.session && r.body.session.id);
  }
  async function tourOutils(titre, prompt, etapes, opts) {
    const sid = (opts && opts.sid) || sidCourant;
    file = etapes.slice();
    const avantMsgs = ((await api(port, 'GET', '/sessions/' + sid)).body.messages || []).length;
    // Approbateur de fond : chaque demande du tour reçoit la decision demandee.
    const approbations = []; let fini = false;
    const decision = (opts && opts.approve) || 'once';
    const fond = (async () => {
      while (!fini) {
        const q = await api(port, 'GET', '/sessions/' + sid + '/approvals');
        if (q.status === 200 && q.body && q.body.pending && q.body.pending.length) {
          const req = q.body.pending[0];
          const dec = await api(port, 'POST', '/sessions/' + sid + '/approvals', { requestId: req.id, decision: decision });
          approbations.push({ req, dec });
        }
        await sleep(20);
      }
    })();
    const t = await tour(port, '/sessions/' + sid + '/messages', prompt);
    fini = true; await fond;
    const appr = approbations.length ? approbations[0] : null;
    const msgs = ((await api(port, 'GET', '/sessions/' + sid)).body.messages || []).slice(avantMsgs);
    console.log('\n== ' + titre + ' -> status=' + t.status + ' reason=' + JSON.stringify(t.reason));
    for (const r of outilsDuTour(msgs)) console.log('   outil : ' + r.replace(/\s+/g, ' ').slice(0, 230));
    for (const a of approbations) console.log('   approbation : cible=' + JSON.stringify(a.req.summary).slice(0, 110) + ' danger=' + a.req.danger + ' decision=' + decision + ' -> ' + a.dec.body.status + (a.dec.body.note ? ' (' + a.dec.body.note + ')' : ''));
    return { t, appr, msgs };
  }

  // (2a) meme cible echoue deux fois : arret net, pas 4 essais.
  sidCourant = await nouvelleSession('2a');
  await tourOutils('2a echecs repetes', 'modifie le titre dans src/app.js',
    [0, 1, 2, 3].map(() => aAppelOutil('edit', { file: 'src/app.js', old: 'INEXISTANT', new: 'x' })));
  // (2b) un dossier : \"c'est un dossier\" + contenu utile.
  sidCourant = await nouvelleSession('2b');
  await tourOutils('2b lecture d un dossier', 'examine le contenu du dossier src',
    [aAppelOutil('read', { file: 'src' })]);
  // (2c) node_modules non nomme : refus ; nomme : accepte.
  sidCourant = await nouvelleSession('2c');
  await tourOutils('2c node_modules non nomme', 'examine la bibliotheque du projet',
    [aAppelOutil('read', { file: 'node_modules/pkg/index.js' })]);
  sidCourant = await nouvelleSession('2c-nomme');
  await tourOutils('2c node_modules nomme', 'examine node_modules/pkg/index.js pour le debug',
    [aAppelOutil('read', { file: 'node_modules/pkg/index.js' })]);
  // (2d) cible DANGER : approbation unique, jamais memorisee.
  sidCourant = await nouvelleSession('2d');
  const d1 = await tourOutils('2d danger, decision session #1', 'ecris node_modules/pkg/nouveau.js contenu: export const y = 2;',
    [aAppelOutil('write', { file: 'node_modules/pkg/nouveau.js', content: 'export const y = 2;\n' })], { approve: 'session' });
  const d2 = await tourOutils('2d danger, meme cible #2 (doit redemander)', 'modifie node_modules/pkg/nouveau.js : remplace y par z',
    [aAppelOutil('edit', { file: 'node_modules/pkg/nouveau.js', old: 'export const y = 2;', new: 'export const z = 3;' })], { approve: 'once' });
  console.log('\nfichiers node_modules/pkg : ' + fs.readdirSync(path.join(proj, 'node_modules', 'pkg')).join(', '));
  try { child.kill('SIGKILL'); } catch (_) {}
  try { stub.close(); } catch (_) {}
  process.exit(0);
}

// P5 (suppression) : un dossier et un fichier demandes par la consigne doivent
// disparaitre du disque (et l'explorateur doit etre notifie). Approbation reelle.
async function scenarioP5() {
  stub.listen(0, '127.0.0.1');
  await new Promise((r) => setTimeout(r, 50));
  const proj = path.join(OUT, 'projet');
  fs.mkdirSync(path.join(proj, 'old'), { recursive: true });
  fs.writeFileSync(path.join(proj, 'old', 'a.txt'), 'x\n');
  fs.writeFileSync(path.join(proj, 'b.txt'), 'y\n');
  const { child, port } = await demarrer(proj);
  reponse = (prompt, n) => file.shift() || { content: 'ok.' };
  const LONG = 'Pour nettoyer le projet avant la prochaine version, supprime le dossier old qui ne sert plus, puis verifie que le reste du projet est coherent et dis-moi ce qui a change.';
  const cas = [
    ['5e modele, dossier via dir (demande longue)', LONG, [aAppelOutil('delete', { dir: 'old' }), { content: 'fait.' }], 'old', 'b.txt'],
    ['5a dossier via file', 'supprime le dossier old', [aAppelOutil('read', { file: 'b.txt' }), aAppelOutil('delete', { file: 'old' }), { content: 'fait.' }], 'old', 'b.txt'],
    ['5b fichier', 'supprime le fichier b.txt', [aAppelOutil('delete', { file: 'b.txt' }), { content: 'fait.' }], 'b.txt', null],
    ['5c dossier via dir', 'supprime le dossier old', [aAppelOutil('delete', { dir: 'old' }), { content: 'fait.' }], 'old', 'b.txt'],
    ['5d hors projet (refus)', 'supprime le fichier ../hors.txt', [aAppelOutil('delete', { file: '../hors.txt' }), { content: 'fait.' }], 'old', 'b.txt'],
  ];
  fs.writeFileSync(path.join(OUT, 'hors.txt'), 'hors projet\n');
  for (const [titre, prompt, etapes, cibleDir, cibleFile] of cas) {
    if (!fs.existsSync(path.join(proj, 'old'))) { fs.mkdirSync(path.join(proj, 'old')); fs.writeFileSync(path.join(proj, 'old', 'a.txt'), 'x\\n'); }
    if (!fs.existsSync(path.join(proj, 'b.txt'))) fs.writeFileSync(path.join(proj, 'b.txt'), 'y\\n');
    const sid = await (async () => { const r = await api(port, 'POST', '/sessions', { title: titre, projectRoot: proj }); return r.body.id || (r.body.session && r.body.session.id); })();
    file = etapes.slice();
    const approb = []; let fini = false;
    const fond = (async () => {
      while (!fini) {
        const q = await api(port, 'GET', '/sessions/' + sid + '/approvals');
        if (q.status === 200 && q.body && q.body.pending && q.body.pending.length) {
          const req = q.body.pending[0];
          const dec = await api(port, 'POST', '/sessions/' + sid + '/approvals', { requestId: req.id, decision: 'once' });
          approb.push({ req, dec });
        }
        await sleep(20);
      }
    })();
    const t = await tour(port, '/sessions/' + sid + '/messages', prompt);
    fini = true; await fond;
    const msgs = ((await api(port, 'GET', '/sessions/' + sid)).body.messages || []);
    console.log('\n== ' + titre + ' -> status=' + t.status + ' reason=' + JSON.stringify(t.reason));
    for (const m of msgs.filter((m) => m.role === 'tool')) console.log('   outil : ' + String(m.content).replace(/\s+/g, ' ').slice(0, 200));
    for (const a of approb) console.log('   approbation : ' + JSON.stringify(a.req.summary) + ' -> ' + a.dec.body.status);
    console.log('   disque : ' + cibleDir + (fs.existsSync(path.join(proj, cibleDir)) ? ' PRESENT' : ' supprime'));
    if (titre.indexOf('5d') === 0) console.log('   disque : hors.txt (hors projet) ' + (fs.existsSync(path.join(OUT, 'hors.txt')) ? 'PRESENT (intact)' : 'SUPPRIME (anomalie)'));
    if (cibleFile) console.log('   disque : ' + cibleFile + (fs.existsSync(path.join(proj, cibleFile)) ? ' PRESENT' : ' supprime'));
    console.log('   evenements change : ' + JSON.stringify(t.evenements.filter((e) => /change/.test(e))));
    if (fs.existsSync(path.join(proj, 'old'))) { /* re-cree pour le cas suivant */ }
    if (!fs.existsSync(path.join(proj, 'old'))) { fs.mkdirSync(path.join(proj, 'old')); fs.writeFileSync(path.join(proj, 'old', 'a.txt'), 'x\n'); }
    if (!fs.existsSync(path.join(proj, 'b.txt'))) fs.writeFileSync(path.join(proj, 'b.txt'), 'y\n');
  }
  try { child.kill('SIGKILL'); } catch (_) {}
  try { stub.close(); } catch (_) {}
  process.exit(0);
}

// P6 (contexte propre, R4-3) : une NOUVELLE demande d'action ne recoit pas
// l'ancienne reponse ; une SUITE ("continue ...") la recoit.
let dernierCorps = null;
async function scenarioP6() {
  stub.listen(0, '127.0.0.1');
  await new Promise((r) => setTimeout(r, 50));
  const proj = path.join(OUT, 'projet'); fs.mkdirSync(proj, { recursive: true });
  fs.writeFileSync(path.join(proj, 'a.txt'), 'a\n');
  const { child, port } = await demarrer(proj);
  const r = await api(port, 'POST', '/sessions', { title: 'r4-p6', projectRoot: proj });
  const sid = r.body.id || (r.body.session && r.body.session.id);
  reponse = () => ({ content: 'MARQUEUR-ANCIEN : erreur precedente sur parse.js' });
  await tour(port, '/sessions/' + sid + '/messages', 'MARQUEUR-ANCIEN : explique moi le projet');
  reponse = () => ({ content: 'ok.' });
  const avant = nAppels;
  await tour(port, '/sessions/' + sid + '/messages', 'ajoute un module de calcul au projet');
  const nouvelle = JSON.stringify(dernierCorps || {});
  console.log('NOUVELLE DEMANDE : ancien marqueur envoye au modele ? ' + (nouvelle.indexOf('MARQUEUR-ANCIEN') !== -1 ? 'OUI (echec)' : 'NON (ok)') + ' | appels=' + (nAppels - avant));
  await tour(port, '/sessions/' + sid + '/messages', 'continue la correction precedente');
  const suite = JSON.stringify(dernierCorps || {});
  console.log('SUITE (continue ...) : ancien marqueur envoye au modele ? ' + (suite.indexOf('MARQUEUR-ANCIEN') !== -1 ? 'OUI (ok)' : 'NON (echec)'));
  try { child.kill('SIGKILL'); } catch (_) {}
  try { stub.close(); } catch (_) {}
  process.exit(0);
}

// P4 (dossier de travail, R4-6) : interieur -> chemins relatifs dans le sous-dossier ;
// exterieur -> refus, rien ecrit ; dossier inexistant -> refus.
async function scenarioP4() {
  stub.listen(0, '127.0.0.1');
  await new Promise((r) => setTimeout(r, 50));
  const proj = path.join(OUT, 'projet');
  fs.mkdirSync(path.join(proj, 'web'), { recursive: true });
  fs.writeFileSync(path.join(proj, 'a.txt'), 'a\n');
  const ext = path.join(OUT, 'ailleurs'); fs.mkdirSync(ext, { recursive: true });
  const { child, port } = await demarrer(proj);
  reponse = (prompt, n) => file.shift() || { content: 'ok.' };
  const r0 = await api(port, 'POST', '/sessions', { title: 'r4-p4', projectRoot: proj });
  const sid = r0.body.id || (r0.body.session && r0.body.session.id);
  async function run(titre, prompt, etapes) {
    file = etapes.slice();
    const approb = []; let fini = false;
    const fond = (async () => {
      while (!fini) {
        const q = await api(port, 'GET', '/sessions/' + sid + '/approvals');
        if (q.status === 200 && q.body && q.body.pending && q.body.pending.length) {
          const req = q.body.pending[0];
          const dec = await api(port, 'POST', '/sessions/' + sid + '/approvals', { requestId: req.id, decision: 'once' });
          approb.push({ req, dec });
        }
        await sleep(20);
      }
    })();
    const t = await tour(port, '/sessions/' + sid + '/messages', prompt);
    fini = true; await fond;
    console.log('\n== ' + titre + ' -> status=' + t.status + ' reason=' + JSON.stringify(t.reason));
    console.log('   evenement workdir : ' + JSON.stringify(t.brut && t.brut.workDir !== undefined ? t.brut.workDir : (t.evenements.indexOf('workdir') !== -1 ? 'present' : 'absent')));
    const msgs = ((await api(port, 'GET', '/sessions/' + sid)).body.messages || []);
    const dernier = msgs[msgs.length - 1] || {};
    console.log('   dernier message : ' + String(dernier.content || '').replace(/\s+/g, ' ').slice(0, 200));
    for (const a of approb) console.log('   approbation : ' + JSON.stringify(a.req.summary).slice(0, 120) + ' -> ' + a.dec.body.status);
    for (const m of msgs.filter((m) => m.role === 'tool')) console.log('   outil : ' + String(m.content).replace(/\\s+/g, ' ').slice(0, 220));
  }
  await run('4a dossier de travail interieur (modele)', 'Travaille dans le dossier web pour creer le fichier note.txt avec une courte phrase, puis confirme que le fichier existe bien dans ce sous-dossier et rien ailleurs.', [
    aAppelOutil('write', { file: 'note.txt', content: 'N\n' }), { content: 'fait.' }]);
  console.log('   disque : web/note.txt ' + (fs.existsSync(path.join(proj, 'web', 'note.txt')) ? 'CREE (dans le sous-dossier)' : 'absent'));
  console.log('   disque : racine/note.txt ' + (fs.existsSync(path.join(proj, 'note.txt')) ? 'PRESENT (anomalie)' : 'absent (ok)'));
  await run('4b chemin hors racine', 'ecris le fichier ' + path.join(ext, 'x.txt') + ' avec X', [
    aAppelOutil('write', { file: '../ailleurs/x.txt', content: 'X\n' }), { content: 'fait.' }]);
  console.log('   disque : ' + path.join(ext, 'x.txt') + ' ' + (fs.existsSync(path.join(ext, 'x.txt')) ? 'CREE (anomalie)' : 'absent (ok)'));
  await run('4c dossier de travail inexistant', 'dossier de travail inexistant pour ecrire a.md', []);
  try { child.kill('SIGKILL'); } catch (_) {}
  try { stub.close(); } catch (_) {}
  process.exit(0);
}

(async () => {
  if (scenario === 'p1') return scenarioP1();
  if (scenario === 'p2') return scenarioP2();
  if (scenario === 'p3') return scenarioP3();
  if (scenario === 'p5') return scenarioP5();
  if (scenario === 'p6') return scenarioP6();
  if (scenario === 'p4') return scenarioP4();
  console.log('scenario inconnu : ' + scenario); process.exit(2);
})().catch((e) => { console.log('ERREUR ' + (e && e.stack || e)); process.exit(1); });
