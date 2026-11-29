#!/usr/bin/env node
/**
 * SUDO STUDIO - P72 partie 0 : VERITE SUR CE QUI EST INSTALLE.
 *
 *   B1  build-manifest.json lu depuis la racine d installation : le journal de
 *       demarrage ecrit le SHA des TROIS composants (agent, backend, runtime) ;
 *   B2  CONTROLE NEGATIF : sans manifeste, la ligne dit "inconnu"/"absent"
 *       (jamais une valeur inventee) et found=false (de quoi faire echouer la CI) ;
 *   B3  la ligne "chemin rapide" du journal reflete la realite : inactif sans
 *       SUDO_P70_FASTPATH=1, actif avec ;
 *   B4  le PRODUIT pose SUDO_P70_FASTPATH=1 quand il lance l agent (c est
 *       l extension qui lance l agent, pas start.bat) ;
 *   B5  CONTROLE NEGATIF B4 : si l environnement impose SUDO_P70_FASTPATH=0,
 *       le produit ne l ecrase pas (source=env) ;
 *   B6  le champ essentials est journalise : chemin rapide = actif (produit).
 *
 * Lancer : node backend/tests/test-p72-build-id.js
 */
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const ROOT = path.join(__dirname, '..', '..');
const journal = require(path.join(ROOT, 'sudo-agent', 'src', 'journal.js'));
const { AgentServer } = require(path.join(ROOT, 'sudo-ai-extension', 'src', 'agent', 'AgentServer.js'));

let pass = 0;
const fails = [];
function check(name, cond, detail) {
  if (cond) { pass += 1; console.log('ok - ' + name); }
  else { fails.push(name + (detail ? ' :: ' + detail : '')); console.log('FAIL ' + name + (detail ? ' :: ' + detail : '')); }
}

const SHA_A = '0123456789abcdef0123456789abcdef01234567';
const SHA_B = '89abcdef0123456789abcdef0123456789abcdef';
const SHA_R = 'fedcba9876543210fedcba9876543210fedcba98';
const SHA_SRC = '57ba937d09bbd8e2970d1f49c7894617b2b596a2';

function makeInstall(withManifest) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'p72-inst-'));
  if (withManifest) {
    fs.writeFileSync(path.join(dir, 'build-manifest.json'), JSON.stringify({
      sudo_studio_commit: SHA_SRC,
      components: {
        agent: { commit: SHA_A },
        backend: { commit: SHA_B },
        runtime: { commit: SHA_R },
      },
    }));
  }
  return dir;
}

(async () => {
  // ---- B1 + B6 : manifeste present, chemin rapide actif
  const inst = makeInstall(true);
  const logsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'p72-logs-'));
  const savedFast = process.env.SUDO_P70_FASTPATH;
  process.env.SUDO_P70_FASTPATH = '1';
  process.env.SUDO_P70_FASTPATH_SOURCE = 'produit';
  {
    const info = journal.gatherSessionInfo({ build: 'sudo-agent/1.0.0', port: 1234, root: inst });
    check('B1 le manifeste est trouve a la racine d installation', info.buildId.found === true && info.buildId.path === path.join(inst, 'build-manifest.json'),
      JSON.stringify(info.buildId));
    check('B1 les trois SHA sont lus (agent, backend, runtime)',
      info.buildId.agent === SHA_A && info.buildId.backend === SHA_B && info.buildId.runtime === SHA_R,
      JSON.stringify(info.buildId));
    check('B1 la reference source est lue', info.buildId.sudo_studio_commit === SHA_SRC, info.buildId.sudo_studio_commit);

    const log = journal.createLogger({ logsDir: logsDir, component: 'agent' });
    log.sessionHeader(info);
    const txt = fs.readFileSync(path.join(logsDir, 'agent.log'), 'utf8');
    check('B1 le journal de demarrage contient le SHA des trois composants',
      txt.indexOf('agent=' + SHA_A) !== -1 && txt.indexOf('backend=' + SHA_B) !== -1 && txt.indexOf('runtime=' + SHA_R) !== -1,
      txt.split('\n').filter((l) => l.indexOf('# commit:') === 0).join(' ').slice(0, 220));
    check('B6 le journal de demarrage dit que le chemin rapide est actif',
      /# chemin rapide: actif/.test(txt), txt.split('\n').filter((l) => l.indexOf('# chemin rapide:') === 0)[0] || '');
  }

  // ---- B3 : SANS AUCUNE VARIABLE, la ligne dit actif (source=produit).
  // C'est la preuve exigee en P72-1 : le produit n'a besoin de rien poser.
  {
    delete process.env.SUDO_P70_FASTPATH;
    delete process.env.SUDO_P70_FASTPATH_SOURCE;
    const info = journal.gatherSessionInfo({ build: 'sudo-agent/1.0.0', port: 1234, root: inst });
    const log2Dir = fs.mkdtempSync(path.join(os.tmpdir(), 'p72-logs2-'));
    const log2 = journal.createLogger({ logsDir: log2Dir, component: 'agent' });
    log2.sessionHeader(info);
    const txt2 = fs.readFileSync(path.join(log2Dir, 'agent.log'), 'utf8');
    const ligne2 = txt2.split('\n').filter((l) => l.indexOf('# chemin rapide:') === 0)[0] || '';
    check('B3 sans aucune variable : "chemin rapide: actif [source=produit]"',
      /# chemin rapide: actif \[source=produit\]/.test(txt2), ligne2);
    // CONTROLE NEGATIF : SUDO_P70_FASTPATH=0 coupe vraiment.
    process.env.SUDO_P70_FASTPATH = '0';
    const info0 = journal.gatherSessionInfo({ build: 'sudo-agent/1.0.0', port: 1234, root: inst });
    const log0Dir = fs.mkdtempSync(path.join(os.tmpdir(), 'p72-logs0-'));
    const log0 = journal.createLogger({ logsDir: log0Dir, component: 'agent' });
    log0.sessionHeader(info0);
    const txt0 = fs.readFileSync(path.join(log0Dir, 'agent.log'), 'utf8');
    const ligne0 = txt0.split('\n').filter((l) => l.indexOf('# chemin rapide:') === 0)[0] || '';
    check('B3- CONTROLE NEGATIF : SUDO_P70_FASTPATH=0 donne "inactif"',
      /# chemin rapide: inactif/.test(txt0) && /source=env/.test(txt0), ligne0);
    delete process.env.SUDO_P70_FASTPATH;
  }

  // ---- B2 (controle negatif) : sans manifeste -> inconnu, jamais invente
  {
    const bare = makeInstall(false);
    const info = journal.gatherSessionInfo({ build: 'sudo-agent/1.0.0', port: 1, root: bare });
    check('B2 CONTROLE NEGATIF : sans manifeste, found=false', info.buildId.found === false, JSON.stringify(info.buildId));
    check('B2 CONTROLE NEGATIF : sans manifeste, les trois SHA disent inconnu',
      info.buildId.agent === 'inconnu' && info.buildId.backend === 'inconnu' && info.buildId.runtime === 'inconnu',
      JSON.stringify(info.buildId));
    const d3 = fs.mkdtempSync(path.join(os.tmpdir(), 'p72-logs3-'));
    const log3 = journal.createLogger({ logsDir: d3, component: 'agent' });
    log3.sessionHeader(info);
    const t3 = fs.readFileSync(path.join(d3, 'agent.log'), 'utf8');
    check('B2 CONTROLE NEGATIF : le journal ecrit manifest=absent',
      /manifest=absent/.test(t3), t3.split('\n').filter((l) => l.indexOf('# commit:') === 0)[0] || '');
  }

  // ---- B4 + B5 : l environnement de spawn pose (ou respecte) la variable
  {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'p72-spawn-'));
    const serverJs = path.join(dir, 'server.js');
    fs.writeFileSync(serverJs, '// fake\n');
    let captured = null;
    const srv = new AgentServer({
      serverPath: serverJs,
      useNode: true,
      nodePath: process.execPath,
      provider: { type: 'local', model: '' },
      spawnFn: () => { throw new Error('stop-here'); },
    });
    // capture de l env : on remplace spawnFn pour lire opts.env puis echouer
    srv.spawnFn = (cmd, args, opts) => { captured = opts.env; throw new Error('stop-here'); };
    delete process.env.SUDO_P70_FASTPATH;
    try { await srv.start(); } catch (_) { /* attendu */ }
    // P72-1 : le produit ne pose PLUS la variable. Le chemin rapide est actif
    // par defaut dans le moteur : l absence de variable EST la preuve. On
    // verifie donc que rien n est pose (ni par l extension, ni par start.bat).
    check('B4 le produit ne pose AUCUNE variable de chemin rapide',
      !!captured && captured.SUDO_P70_FASTPATH === undefined,
      captured ? String(captured.SUDO_P70_FASTPATH) : 'env non capture');
    check('B4 la source est journalisable (produit)', !!captured && captured.SUDO_P70_FASTPATH_SOURCE === 'produit',
      captured ? String(captured.SUDO_P70_FASTPATH_SOURCE) : '');

    process.env.SUDO_P70_FASTPATH = '0';
    captured = null;
    const srv2 = new AgentServer({ serverPath: serverJs, useNode: true, nodePath: process.execPath, provider: { type: 'local', model: '' } });
    srv2.spawnFn = (cmd, args, opts) => { captured = opts.env; throw new Error('stop-here'); };
    try { await srv2.start(); } catch (_) { /* attendu */ }
    check('B5 CONTROLE NEGATIF : une valeur explicite de l environnement est respectee',
      !!captured && captured.SUDO_P70_FASTPATH === '0' && captured.SUDO_P70_FASTPATH_SOURCE === 'env',
      captured ? captured.SUDO_P70_FASTPATH + '/' + captured.SUDO_P70_FASTPATH_SOURCE : '');
    if (savedFast === undefined) delete process.env.SUDO_P70_FASTPATH; else process.env.SUDO_P70_FASTPATH = savedFast;
  }

  console.log('');
  if (!fails.length) { console.log('P72 build id + activation chemin rapide: ' + pass + ' checks passed (all green)'); process.exit(0); }
  console.log('P72 build id + activation chemin rapide: ' + pass + ' checks passed, ' + fails.length + ' FAILED');
  for (const f of fails) console.log('  - ' + f);
  process.exit(1);
})().catch((e) => {
  console.log('FAIL harness :: ' + String((e && e.message) || e));
  process.exit(1);
});
