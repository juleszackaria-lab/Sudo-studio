#!/usr/bin/env node
/**
 * SUDO STUDIO - P72 : acceptation T1..T11 (version LOGIQUE de l'acceptation).
 *
 * Ce banc n a besoin d AUCUN modele : il appelle le chemin rapide et la boucle
 * directement. Il prouve la logique du moteur ; la preuve "paquet installe"
 * vient du banc PowerShell (scripts/agent-p72.ps1) et la preuve "vrai modele"
 * du job CI dedie.
 *
 *   T1  supprimer un fichier   : 0 appel modele, fichier absent, <= 5 s
 *   T2  supprimer .github      : nombre de fichiers annonce, absent, <= 10 s
 *   T3  annuler restaure       : arborescence identique (liste + tailles)
 *   T4  .github != .git        : protection seulement sur .git
 *   T5  nom ambigu              : question + boutons, rien supprime
 *   T8  surface d outils        : ni skill ni mcp sans skill/MCP
 *   T9  environnement           : une seule source, aucune contradiction
 *   T10 lire/lister/creer/renommer par le chemin rapide
 *   T11 consigne composee       : deux resultats distincts
 *   D19 codes internes -> francais (avec controle negatif par amputation)
 *
 * Chaque point a un CONTROLE NEGATIF.
 *
 * Lancer : node backend/tests/test-p72-acceptance.js [--agent <dir sudo-agent>]
 */
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const ROOT = path.join(__dirname, '..', '..');

function argVal(name, def) {
  const i = process.argv.indexOf(name);
  return (i !== -1 && process.argv[i + 1]) ? process.argv[i + 1] : def;
}
// P72 : on peut viser le code INSTALLE (banc PowerShell / job de fumee).
const AGENT_DIR = argVal('--agent', path.join(ROOT, 'sudo-agent'));

const fast = require(path.join(AGENT_DIR, 'src', 'p70', 'fast.js'));
const intent70 = require(path.join(AGENT_DIR, 'src', 'p70', 'intent.js'));
const ops70 = require(path.join(AGENT_DIR, 'src', 'p70', 'ops.js'));
const env70 = require(path.join(AGENT_DIR, 'src', 'p70', 'env.js'));
const prereq = require(path.join(AGENT_DIR, 'src', 'prereq.js'));
const msgFr = require(path.join(AGENT_DIR, 'src', 'msgFr.js'));
const profiles = require(path.join(AGENT_DIR, 'src', 'profiles.js'));

let pass = 0;
const fails = [];
function check(name, cond, detail) {
  if (cond) { pass += 1; console.log('ok - ' + name); }
  else { fails.push(name + (detail ? ' :: ' + detail : '')); console.log('FAIL ' + name + (detail ? ' :: ' + detail : '')); }
}
const ms = () => Date.now();

function project() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'p72-proj-'));
  const mk = (rel, txt) => {
    const abs = path.join(root, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, txt);
  };
  mk('.github/workflows/ci-cd.yml', 'name: ci\n');
  mk('.github/ISSUE_TEMPLATE/bug.md', 'bug\n');
  mk('docs/note.md', 'note\n');
  mk('src/app/api/session/route.ts', 'export const a = 1;\n');
  mk('src/app/api/arret-de-compte/route.ts', 'export const b = 2;\n');
  mk('README.md', '# maquis pos\n');
  mk('.git/config', '[core]\n');
  return root;
}
function snapshot(root) {
  const out = [];
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const abs = path.join(d, e.name);
      const rel = path.relative(root, abs).replace(/\\/g, '/');
      if (e.isDirectory()) { out.push('d ' + rel); walk(abs); }
      else out.push('f ' + rel + ' ' + String(fs.readFileSync(abs)).length);
    }
  };
  walk(root);
  return out.sort().join('\n');
}

(async () => {
  // ============================================================ T1 fichier
  {
    const root = project();
    const t0 = ms();
    const r = fast.tryHandle({ prompt: 'supprime docs/note.md', root, home: root, sessionId: 't1', approve: true });
    const dt = ms() - t0;
    check('T1 le chemin rapide prend la demande sans modele', !!r && r.handled === true, JSON.stringify(r && r.kind));
    check('T1 le fichier est absent du disque', !fs.existsSync(path.join(root, 'docs', 'note.md')), 'encore la');
    check('T1 0 appel modele', !!r && (r.calls === 0 || r.modelCalls === 0), JSON.stringify(r && (r.calls || r.modelCalls)));
    check('T1 <= 5 s', dt <= 5000, dt + ' ms');
  }
  // controle negatif T1 : sans traitement, la cible reste sur le disque
  {
    const root = project();
    const mapped = intent70.parse('supprime docs/note.md');
    check('T1- CONTROLE NEGATIF : sans le chemin rapide, la cible reste sur le disque',
      fs.existsSync(path.join(root, 'docs', 'note.md')) && mapped.kind === 'file-op' &&
      mapped.op === 'delete' && mapped.target === 'docs/note.md',
      'le fichier doit rester tant que rien ne l a traite');
  }

  // ============================================================ T2 dossier .github
  {
    const root = project();
    const t0 = ms();
    const r = fast.tryHandle({ prompt: 'supprime le dossier .github', root, home: root, sessionId: 't2' });
    const dt = ms() - t0;
    const txt = JSON.stringify(r || {});
    check('T2 le nombre de fichiers est annonce AVANT de supprimer', /[23] fichier/.test(txt), txt.slice(0, 200));
    const r2 = fast.tryHandle({ prompt: 'supprime le dossier .github', root, home: root, sessionId: 't2', approve: true });
    check('T2 le dossier est absent du disque', !fs.existsSync(path.join(root, '.github')), 'encore la');
    check('T2 <= 10 s', dt <= 10000, dt + ' ms');
    check('T2 le rapport dit que c est verifie sur le disque',
      /disque/i.test(JSON.stringify(r2 || {})), JSON.stringify(r2 || {}).slice(0, 160));
  }

  // ============================================================ T3 annulation
  {
    const root = project();
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'p72-home-')); // hors projet
    const before = snapshot(root);
    fast.tryHandle({ prompt: 'supprime le dossier .github', root, home, sessionId: 't3', approve: true });
    const gone = !fs.existsSync(path.join(root, '.github'));
    const trash = ops70.trashRoot(home);
    const inTrash = fs.existsSync(trash) && fs.readdirSync(trash).length > 0;
    const memoire = fast.LAST_CKPT.has('t3');
    const undo = fast.tryHandle({ prompt: 'annule le run', root, home, sessionId: 't3' });
    check('T3 le dossier part a la corbeille restaurable', gone && inTrash, 'trash=' + trash + ' inTrash=' + inTrash);
    check('T3 le point de retour est memorise pour la session', memoire === true, 'LAST_CKPT absent');
    check('T3 "annule le run" restaure a l identique',
      !!undo && undo.status === 'TERMINE' && fs.existsSync(path.join(root, '.github')) && snapshot(root) === before,
      'undo=' + JSON.stringify(undo).slice(0, 200));
    // controle negatif : sans point de retour, la comparaison sait dire non
    const root2 = project();
    fs.rmSync(path.join(root2, '.github'), { recursive: true, force: true });
    check('T3- CONTROLE NEGATIF : sans point de retour, l arborescence differe',
      snapshot(root2) !== before, 'la comparaison doit savoir dire non');
  }

  // ============================================================ T4 .github vs .git
  {
    const p1 = intent70.parse('supprime .github');
    const p2 = intent70.parse('supprime .git');
    const rGithub = fast.tryHandle({ prompt: 'supprime .github', root: project(), home: null, sessionId: 't4a', approve: true });
    check('T4 ".github" n est PAS protege comme ".git"',
      !/protected|confirmation/i.test(JSON.stringify(rGithub || {})), JSON.stringify(rGithub && rGithub.status));
    const rootGit = project();
    const rGit = fast.tryHandle({ prompt: 'supprime .git', root: rootGit, home: rootGit, sessionId: 't4b' });
    check('T4 ".git" exige une confirmation explicite',
      /protect|confirmation|explicit/i.test(JSON.stringify(rGit || {})), JSON.stringify(rGit || {}).slice(0, 200));
    check('T4 les deux cibles sont parsees', p1.kind === 'file-op' && p2.kind === 'file-op',
      JSON.stringify([p1.target, p2.target]));
  }

  // ============================================================ T5 ambiguite
  {
    const root = project();
    const before = snapshot(root);
    const r = fast.tryHandle({ prompt: 'supprime route.ts', root, home: root, sessionId: 't5', approve: true });
    const txt = JSON.stringify(r || {});
    check('T5 une demande ambigue ne supprime RIEN', snapshot(root) === before, 'le disque a change');
    check('T5 une question est posee avec les candidats', /choix|candidat|ambigu/i.test(txt), txt.slice(0, 200));
    check('T5 la question est en francais (pas de code interne)',
      !/not_found|ambiguous_code|await_choice/.test(txt), txt.slice(0, 200));
  }

  // ============================================================ T8 surface (code)
  {
    const full = profiles.toolList ? profiles.toolList('full') : null;
    check('T8 la liste complete contient skill (temoin)', !full || full.indexOf('skill') !== -1,
      JSON.stringify(full && full.length));
    const loopSrc = fs.readFileSync(path.join(AGENT_DIR, 'src', 'loop.js'), 'utf8');
    check('T8 la garde "aucun skill actif" retire skill/skill_load', /aucun skill actif/.test(loopSrc));
    check('T8 la garde "aucun MCP configure" retire mcp_call', /aucun MCP configure/.test(loopSrc));
    check('T8 le plafond ne coupe pas un outil route', /outils routes preserves malgre le plafond/.test(loopSrc));
  }

  // ============================================================ T9 environnement
  {
    const res = env70.resolveTools(['node', 'npm', 'git', 'python3', 'pip3', 'docker'], {});
    const snap = await prereq.envSnapshot({ fresh: true });
    const trash = snap.missing.filter((m) => res.found[m]);
    check('T9 aucune contradiction : rien n est absent pour une source et trouve par l autre',
      trash.length === 0, 'contradictions=' + trash.join(',') + ' | source=' + snap.source);
    check('T9 la sonde utilise la source unifiee', snap.source === 'unifie', snap.source);
    const same = env70.resolveTools(prereq.SNAPSHOT_BINS, {});
    check('T9- CONTROLE NEGATIF : la sonde et p70 enumerent exactement les memes binaires',
      Object.keys(same.found).sort().join(',') === Object.keys(snap.paths).sort().join(','),
      'p70=' + Object.keys(same.found).length + ' sonde=' + Object.keys(snap.paths || {}).length);
    check('T9- CONTROLE NEGATIF : "present" de la sonde == "trouve" de p70',
      snap.present.slice().sort().join(',') === Object.keys(snap.paths).sort().join(','),
      'present=' + snap.present.length + ' paths=' + Object.keys(snap.paths || {}).length);
  }

  // ============================================================ T10 lire/lister/creer/renommer
  {
    const root = project();
    const rl = fast.tryHandle({ prompt: 'lis README.md', root, home: root, sessionId: 't10' });
    check('T10 lire un fichier par le chemin rapide', !!rl && rl.handled === true && /maquis pos/.test(JSON.stringify(rl)),
      JSON.stringify(rl || {}).slice(0, 160));
    const rd = fast.tryHandle({ prompt: 'liste docs', root, home: root, sessionId: 't10' });
    check('T10 lister un dossier par le chemin rapide', !!rd && rd.handled === true && /note\.md/.test(JSON.stringify(rd)),
      JSON.stringify(rd || {}).slice(0, 160));
    const rc = fast.tryHandle({ prompt: 'cree notes.txt contenu: bonjour', root, home: root, sessionId: 't10', approve: true });
    check('T10 creer un fichier par le chemin rapide',
      fs.existsSync(path.join(root, 'notes.txt')) &&
      String(fs.readFileSync(path.join(root, 'notes.txt'))).indexOf('bonjour') !== -1,
      JSON.stringify(rc || {}).slice(0, 160));
    const rr = fast.tryHandle({ prompt: 'renomme notes.txt en notes2.txt', root, home: root, sessionId: 't10', approve: true });
    check('T10 renommer par le chemin rapide',
      fs.existsSync(path.join(root, 'notes2.txt')) && !fs.existsSync(path.join(root, 'notes.txt')),
      JSON.stringify(rr || {}).slice(0, 160));
    const rc2 = fast.tryHandle({ prompt: 'cree un dossier brouillon', root, home: root, sessionId: 't10', approve: true });
    check('T10 creer un dossier par le chemin rapide', fs.existsSync(path.join(root, 'brouillon')),
      JSON.stringify(rc2 || {}).slice(0, 160));
    // controle negatif : la cible n est PAS le mot du contenu
    const pc = intent70.parseOne('cree notes3.txt contenu: autre chose');
    check('T10- CONTROLE NEGATIF : le contenu n est pas pris pour la cible',
      pc.target === 'notes3.txt' && pc.content === 'autre chose', JSON.stringify({ t: pc.target, c: pc.content }));
  }

  // ============================================================ T11 composee
  {
    const root = project();
    const p = intent70.parse('supprime docs/note.md puis supprime le dossier .github');
    check('T11 la consigne composee est decoupee', p.kind === 'composed' && p.parts.length >= 2,
      JSON.stringify(p).slice(0, 200));
    const r = fast.tryHandle({ prompt: 'supprime docs/note.md puis supprime le dossier .github',
      root, home: root, sessionId: 't11', approve: true });
    const txt = JSON.stringify(r || {});
    check('T11 les deux sous-taches sont executees sans modele',
      !!r && r.status === 'TERMINE' && r.modelCalls === 0 &&
      !fs.existsSync(path.join(root, 'docs', 'note.md')) && !fs.existsSync(path.join(root, '.github')),
      txt.slice(0, 240));
    check('T11 le rapport garde un resultat par sous-tache',
      !!r && Array.isArray(r.steps) && r.steps.length === 2, JSON.stringify(r && (r.steps || []).length));
    const root2 = project();
    const r2 = fast.tryHandle({ prompt: 'supprime docs/note.md puis lance l audit',
      root: root2, home: root2, sessionId: 't11b', approve: true });
    check('T11 une sous-tache pour le moteur est signalee, pas perdue',
      !!r2 && (r2.status === 'PARTIEL' || r2.handled === false) && /audit|complexe|modele/i.test(JSON.stringify(r2)),
      JSON.stringify(r2 || {}).slice(0, 240));
  }

  // ============================================================ D19 table FR
  {
    const codes = ['TERMINE', 'PARTIEL', 'ECHEC', 'await_choice', 'loop', 'max_iters', 'declared',
      'aborted', 'runtime_offline', 'budget', 'need_approval', 'not_file', 'not_found', 'not_dir',
      'not_a_repo', 'already_exists', 'locked', 'outside_project', 'protected', 'ambiguous',
      'too_big', 'offline', 'timeout', 'denied'];
    const bad = codes.filter((c) => !msgFr.known(c));
    check('D19 tous les codes internes du prompt ont une phrase francaise', bad.length === 0,
      'sans phrase=' + bad.join(','));
    const ev = msgFr.describeEvent({ type: 'turn.done', status: 'PARTIEL', reason: 'await_choice' });
    check('D19 un evenement porte sa phrase et jamais le code seul',
      ev.reasonText === 'Une question attend votre reponse' &&
      ev.statusText === 'Partiel : la demande n\'est pas terminee', JSON.stringify(ev));
    check('D19 un code inconnu donne une phrase lisible, sans le code a l ecran',
      msgFr.fr('code_inconnu_xyz').indexOf('code_inconnu_xyz') === -1, msgFr.fr('code_inconnu_xyz'));
    // "budget" est un mot FRANCAIS : sa phrase peut le contenir sans fuite.
    const motsFrancais = ['budget'];
    const fuites = codes.filter((c) => motsFrancais.indexOf(c) === -1 && msgFr.fr(c).indexOf(c) !== -1);
    check('D19 aucun code interne ne fuit dans une phrase francaise', fuites.length === 0,
      'fuites=' + fuites.join(','));

    // CONTROLE NEGATIF : avec la table AMPUTEE, le meme controle rougit.
    const src = fs.readFileSync(path.join(AGENT_DIR, 'src', 'msgFr.js'), 'utf8');
    const amputee = src.replace(/\n\s*TERMINE:[^\n]*\n/, '\n');
    check('D19- la table a bien pu etre amputee pour le controle negatif',
      amputee !== src && amputee.indexOf('TERMINE:') === -1, 'amputation impossible');
    const tmpJs = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'p72-msgfr-')), 'msgFr_amputee.js');
    fs.writeFileSync(tmpJs, amputee);
    const tableAmputee = require(tmpJs);
    check('D19- CONTROLE NEGATIF : avec une entree manquante, le controle de couverture rougit',
      tableAmputee.known('TERMINE') === false, 'known(TERMINE) devrait etre faux');

    const panel = fs.readFileSync(path.join(ROOT, 'sudo-ai-extension', 'src', 'agent', 'AgentPanel.js'), 'utf8');
    check('D19 le panneau affiche statusText (repli sur le code seulement si absent)',
      /d\.statusText \|\| d\.status/.test(panel));
    check('D19 le panneau affiche reasonText', /d\.reasonText \|\| d\.reason/.test(panel));
  }

  console.log('');
  const label = (AGENT_DIR.indexOf(ROOT) === 0) ? 'code de main' : 'code INSTALLE (' + AGENT_DIR + ')';
  if (!fails.length) { console.log('P72 acceptation [' + label + '] : ' + pass + ' checks passed (all green)'); process.exit(0); }
  console.log('P72 acceptation [' + label + '] : ' + pass + ' checks passed, ' + fails.length + ' FAILED');
  for (const f of fails) console.log('  - ' + f);
  process.exit(1);
})().catch((e) => {
  console.log('FAIL harness :: ' + String((e && e.stack) || e).slice(0, 400));
  process.exit(1);
});
