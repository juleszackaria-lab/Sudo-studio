#!/usr/bin/env node
/**
 * E1-2 : suite PURE (aucun reseau, aucun modele, aucun editeur).
 *
 * Elle verifie ce que E1-2 ajoute :
 *   1. le registre declare les fonctions du LOGICIEL (source unique de l'aide) ;
 *   2. le routeur de plateforme en derive ses domaines et route les phrases
 *      demandees, sans jamais voler une demande de fichier ni une question ;
 *   3. les changements de fichiers rafraichissent l'explorateur et revelent le
 *      fichier (avec un faux vscode qui note les commandes) ;
 *   4. les phrases francaises des codes de plateforme (pas de code a l'ecran) ;
 *   5. l'invariant d'affichage : un tour TERMINE sans texte devient un ECHEC
 *      visible et reessayable (AgentEngine reel, serveur simule) ;
 *   6. le correctif deterministe du .gitignore : propose, jamais applique sans
 *      accord.
 *
 * ASCII only.
 */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('module');
const http = require('http');

const REPO = path.join(__dirname, '..', '..');
const SRC = path.join(REPO, 'sudo-agent', 'src');
const EXT = path.join(REPO, 'sudo-ai-extension', 'src', 'agent');

// 'vscode' n'existe pas hors editeur : le moteur et le panneau sont charges
// avec une API minimale (le panneau n'en a besoin qu'a l'execution).
const fakeVscode = { commands: { executeCommand() {} }, Uri: { file: (p) => ({ fsPath: p }) },
  workspace: { workspaceFolders: [] }, window: {} };
const loadOrig = Module._load;
Module._load = function (request) {
  if (request === 'vscode') return fakeVscode;
  return loadOrig.apply(this, arguments);
};

let pass = 0;
const fails = [];
function check(name, ok, detail) {
  if (ok) { pass += 1; console.log('ok - ' + name); }
  else { fails.push(name + (detail ? ' :: ' + detail : '')); console.log('FAIL ' + name + (detail ? ' :: ' + detail : '')); }
}

(async () => {
  const registry = require(path.join(SRC, 'capabilityRegistry'));
  const route = require(path.join(SRC, 'p70', 'platform-route'));
  const msgFr = require(path.join(SRC, 'msgFr'));
  const changes = require(path.join(EXT, 'changes'));
  const biz = require(path.join(SRC, 'biz'));
  const fast = require(path.join(SRC, 'p70', 'fast'));
  const platform = require(path.join(SRC, 'platform'));

  // 1. registre ------------------------------------------------------------
  const PLAT = registry.platform();
  check('1 dix fonctions du logiciel sont declarees au registre', PLAT.length >= 9,
    String(PLAT.length));
  const ids = ['project_analysis', 'doctor', 'devops', 'environment', 'logs',
    'license', 'extensions', 'runtime', 'admin', 'audit'];
  check('1b les identifiants attendus sont tous presents',
    ids.every((id) => !!registry.get(id)), JSON.stringify(ids.filter((id) => !registry.get(id))));
  check('1c chaque fonction declare libelle, phrases, params, resultat, approbation, edition',
    PLAT.every((c) => c.libelle && Array.isArray(c.phrases) && c.phrases.length >= 1 &&
      Array.isArray(c.params) && c.resultat && c.approbation && c.edition),
    JSON.stringify(PLAT.filter((c) => !c.resultat).map((c) => c.id)));
  const help = registry.helpText();
  check('1d l aide liste CHAQUE fonction avec un exemple de phrase',
    PLAT.every((c) => help.indexOf(c.libelle) !== -1 && help.indexOf('"' + c.phrases[0] + '"') !== -1),
    JSON.stringify(PLAT.filter((c) => help.indexOf(c.phrases[0]) === -1).map((c) => c.id)));
  check('1e l aide garde les operations de fichiers', help.indexOf('Supprimer un fichier') !== -1);

  // 2. routage -------------------------------------------------------------
  const cases = [
    ['analyse le projet', 'project_analysis_run'],
    ['lance le system doctor', 'doctor_run'],
    ['qu est-ce qui manque', 'doctor_run'],
    ['montre le pipeline CI', 'devops_read'],
    ['quel est mon environnement', 'environment_read'],
    ['montre les erreurs recentes', 'logs_read'],
    ['quelle licence', 'license_status'],
    ['extensions actives', 'extensions_list'],
    ['montre le runtime', 'runtime_status'],
    ['montre les utilisateurs', 'admin_read'],
  ];
  const bad = [];
  for (const [phrase, tool] of cases) {
    const p = route.parse(phrase);
    if (!p || p.tool !== tool) bad.push(phrase + ' -> ' + JSON.stringify(p));
  }
  check('2 les fonctions du logiciel sont routees AVANT le modele', bad.length === 0,
    JSON.stringify(bad));
  const forbidden = ['explique le projet', 'supprime le dossier github', '1+1 font combien',
    'que sais-tu faire ?', 'resume ce projet', 'corrige le gitignore', 'lis notes.txt'];
  const stolen = forbidden.filter((x) => route.parse(x) !== null);
  check('2b aucune demande de fichier, question ou calcul n est volee par la plateforme',
    stolen.length === 0, JSON.stringify(stolen));
  check('2c les domaines viennent du REGISTRE (pas d une liste en doublon)',
    route.DOMAINS.length === registry.platformDomains().length,
    route.DOMAINS.length + ' vs ' + registry.platformDomains().length);

  // 3. changements de fichiers -> editeur -----------------------------------
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'e1-2-'));
  const calls = [];
  const vsc = {
    commands: { executeCommand: (cmd, arg) => { calls.push({ cmd, arg: arg && arg.fsPath ? arg.fsPath : arg }); } },
    Uri: { file: (p) => ({ fsPath: p }) },
  };
  const r1 = changes.applyChange({ vscode: vsc, root: tmp, change: { kind: 'modified', path: 'src/a.js' } });
  check('3 un changement rafraichit l explorateur',
    r1.refreshed && calls.some((c) => c.cmd === 'workbench.files.action.refreshFilesExplorer'),
    JSON.stringify(calls));
  check('3b le fichier modifie est revele',
    r1.revealed === 'src/a.js' && calls.some((c) => c.cmd === 'revealInExplorer'),
    JSON.stringify(r1));
  const before = calls.length;
  const r2 = changes.applyChange({ vscode: vsc, root: tmp, change: { kind: 'deleted', path: 'src/b.js' } });
  check('3c un fichier supprime n est pas revele (il n existe plus)',
    r2.refreshed && !r2.revealed && calls.slice(before).every((c) => c.cmd !== 'revealInExplorer'));
  const r3 = changes.applyChange({ vscode: vsc, root: tmp, change: { kind: 'modified', path: '../../secret' } });
  check('3d un chemin hors projet n est jamais revele', !r3.revealed && r3.refreshed === true);
  const r4 = changes.applyChange({ vscode: null, root: tmp, change: { kind: 'created', path: 'x' } });
  check('3e sans editeur, le module le DIT au lieu de planter', !!r4.error);
  check('3f un renommage revele la destination', (() => {
    const c2 = [];
    const v2 = { commands: { executeCommand: (cmd, arg) => c2.push(arg && arg.fsPath) }, Uri: { file: (p) => ({ fsPath: p }) } };
    const r = changes.applyChange({ vscode: v2, root: tmp, change: { kind: 'renamed', from: 'a.js', to: 'b.js' } });
    return r.revealed === 'b.js';
  })());

  // 4. phrases francaises ---------------------------------------------------
  check('4 un code de plateforme reussi devient une phrase francaise',
    /Termine par la fonction analyse du projet/.test(msgFr.fr('plateforme_project_analysis_run_ok')),
    msgFr.fr('plateforme_project_analysis_run_ok'));
  check('4b une fonction hors edition est DITE telle quelle',
    /non incluse dans votre edition/.test(msgFr.fr('plateforme_devops_read_not_in_edition')));
  const ev = msgFr.describeEvent({ type: 'turn.done', status: 'PARTIEL', reason: 'plateforme_admin_read_not_in_edition' });
  check('4c la ligne de statut porte le refus d edition, pas un code',
    /non incluse dans votre edition/.test(String(ev.statusText || '')), JSON.stringify(ev));

  // 5. invariant d'affichage (AgentEngine reel, serveur simule) -------------
  const { AgentEngine } = require(path.join(EXT, 'AgentEngine'));
  const fakeServer = {
    started: true, port: 1,
    request: async (p) => {
      if (p === '/sessions') return { status: 201, body: { id: 's1' } };
      if (/\/mode$/.test(p)) return { status: 200, body: { ok: true } };
      return { status: 200, body: { meta: {} } };
    },
    // un tour TERMINE sans aucun texte : ce que l'ecran affichait comme
    // \"Build termine\" muet.
    stream: async (p, body, onSse) => {
      onSse('turn.start', { type: 'turn.start' });
      onSse('message.start', { type: 'message.start' });
      return { status: 'TERMINE', text: '', reason: '', filesModified: [] };
    },
  };
  const eng = new AgentEngine({ server: fakeServer, provider: null, projectRoot: tmp });
  const res = await eng.run({ prompt: 'test', mode: 'build' });
  check('5 un tour TERMINE sans texte devient un ECHEC visible et reessayable',
    res.status === 'ECHEC' && res.retryable === true && String(res.reply || '').length > 20,
    JSON.stringify({ s: res.status, r: res.retryable }));
  check('5b l ECHEC explique pourquoi (aucune reussite muette)',
    /sans aucune reponse|aucune reponse/i.test(String(res.reply || '')), String(res.reply));

  // 5c : un tour avec texte garde son statut et son texte
  fakeServer.stream = async (p, body, onSse) => {
    onSse('message.done', { type: 'message.done', text: 'Resultat : 1+1 = 2' });
    return { status: 'TERMINE', reason: '', filesModified: [] };
  };
  const eng2 = new AgentEngine({ server: fakeServer, provider: null, projectRoot: tmp });
  const res2 = await eng2.run({ prompt: 'test', mode: 'build' });
  check('5c un chemin sans flux (aucun delta) affiche quand meme sa reponse',
    res2.status === 'TERMINE' && /1\+1 = 2/.test(String(res2.reply || '')), String(res2.reply));

  // 6. correctif deterministe du .gitignore ---------------------------------
  const proj = fs.mkdtempSync(path.join(os.tmpdir(), 'e1-2-gi-'));
  fs.writeFileSync(path.join(proj, 'package.json'), '{}');
  fs.writeFileSync(path.join(proj, '.gitignore'), 'node_modules\n');
  const plan = biz.mkignorePlan(proj);
  check('6 le plan dit ce qui MANQUE sans rien ecrire',
    plan.ok && plan.added.length > 0 && fs.readFileSync(path.join(proj, '.gitignore'), 'utf8') === 'node_modules\n');
  const ask = fast.tryHandle({ prompt: 'corrige le gitignore', root: proj, sessionId: 's-gi' });
  check('6b la correction est PROPOSEE (approbation), pas appliquee',
    ask.status === 'EN_ATTENTE' && fs.readFileSync(path.join(proj, '.gitignore'), 'utf8') === 'node_modules\n');
  check('6c la proposition porte le diff', /\n\+/.test(String(ask.text || '')), String(ask.text).slice(0, 80));
  const yes = fast.tryHandle({ prompt: 'oui', root: proj, sessionId: 's-gi' });
  check('6d apres accord, le .gitignore est ecrit et verifie',
    yes.status === 'TERMINE' && fs.readFileSync(path.join(proj, '.gitignore'), 'utf8').indexOf('.env') !== -1,
    yes.status);

  // 7. environnement lisible + refus sans identifiant technique ------------
  //    (P-R : la reponse "quel est mon environnement" affichait du JSON brut et
  //    le refus d edition affichait "(admin)").
  const be = await new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      const send = (code, obj) => {
        res.writeHead(code, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(obj));
      };
      if (req.url === '/api/platform/edition') {
        return send(200, { edition: 'community', features: { environment: true, admin: false } });
      }
      if (req.url === '/api/environment/status') {
        return send(200, { platform: 'win32 x64', hostname: 'PC-TEST', cpu_cores: 8,
          total_ram_gb: 16, free_ram_gb: 6,
          tools: [{ name: 'Node.js', installed: true, version: '20.11.0',
            path: 'C:\\Program Files\\nodejs\\node.exe' }, { name: 'Docker', installed: false }] });
      }
      return send(404, { error: 'not found' });
    });
    srv.listen(0, '127.0.0.1', () => resolve({ srv, port: srv.address().port }));
  });
  const ctxBe = { root: os.tmpdir(), home: os.tmpdir(), ctxTokens: 4096,
    backendUrl: 'http://127.0.0.1:' + be.port, backendToken: 'jeton-test' };
  platform.resetEditionCache();
  const envr = await platform.run(ctxBe, 'environment_read', {});
  const envTxt = String(envr.summary || '');
  check('7a environment_read rend une ligne par outil (nom, version, chemin), pas du JSON',
    envr.ok && /Node\.js : 20\.11\.0 \(.+node\.exe\)/.test(envTxt) && envTxt.indexOf('{"') === -1,
    envTxt.slice(0, 160));
  check('7b un outil absent est dit ABSENT, aucune valeur inventee',
    /Docker : absent/.test(envTxt), envTxt.slice(0, 160));
  const adm = await platform.run(ctxBe, 'admin_read', {});
  const errTxt = String(adm.error || '');
  check('7c refus hors edition : comprehensible et SANS identifiant technique',
    adm.code === 'not_in_edition' && /pas incluse dans votre edition/.test(errTxt) &&
    errTxt.indexOf('(admin)') === -1 && errTxt.indexOf('admin') === -1, errTxt);
  be.srv.close();

  console.log('');
  console.log('E1-2 : ' + pass + ' checks passed, ' + fails.length + ' failed');
  if (fails.length) { for (const f of fails) console.log('  FAIL ' + f); process.exit(1); }
})().catch((e) => { console.error('ECHEC : ' + (e && e.stack || e)); process.exit(1); });
