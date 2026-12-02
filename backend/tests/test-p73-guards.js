#!/usr/bin/env node
/**
 * SUDO STUDIO - P73-B : UNE SEULE suppression (fichiers ET dossiers recursifs),
 * partagee par l'outil "delete" (chemin modele) et par le chemin RAPIDE, avec :
 *   - un plan affiche avant d'agir (chemin, type, nombre de fichiers, taille) ;
 *   - une corbeille restaurable (%LOCALAPPDATA%\SudoStudio\agent\trash\<id>) ;
 *   - le refus des cibles protegees (.git, node_modules) sans confirmation ;
 *   - une verification sur le disque apres l'action.
 *
 * Controles negatifs (le test doit etre ROUGE si la protection tombe) :
 *   - sans confirmation, ".git" n'est PAS supprime (et le dossier reste) ;
 *   - AVEC confirmation, la meme cible est supprimee : c'est bien la protection
 *     qui bloque, pas autre chose ;
 *   - un fichier non lu pendant la session n'est pas supprime par l'outil.
 *
 * ASCII only. Duree attendue : < 2 s.
 */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const ops = require(path.join(ROOT, 'sudo-agent', 'src', 'p70', 'ops.js'));
const tools = require(path.join(ROOT, 'sudo-agent', 'src', 'tools.js'));

let pass = 0;
const fails = [];
function check(name, cond, detail) {
  if (cond) { pass += 1; console.log('ok - ' + name); }
  else { fails.push(name + (detail ? ' :: ' + detail : '')); console.log('FAIL ' + name + (detail ? ' :: ' + detail : '')); }
}

function mkProjet() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'p73g-'));
  fs.mkdirSync(path.join(root, '.github', 'workflows'), { recursive: true });
  fs.writeFileSync(path.join(root, '.github', 'workflows', 'ci.yml'), 'name: ci\n');
  fs.mkdirSync(path.join(root, '.git', 'objects'), { recursive: true });
  fs.writeFileSync(path.join(root, '.git', 'HEAD'), 'ref: refs/heads/main\n');
  fs.writeFileSync(path.join(root, 'README.md'), '# projet\n');
  return root;
}

// --- ctx minimal pour l'OUTIL delete (le vrai handler, pas une copie) -------
function ctxPour(root, home) {
  const session = { id: 's1', meta: { readFiles: [] } };
  const store = {
    get: () => session,
    update: (id, fn) => { fn(session); return session; },
    append: () => {},
  };
  return { root, home, sessionId: 's1', session, store, mode: 'build', corr: 'p73-test',
    log: { info() {}, warn() {}, error() {}, debug() {} },
    onEvent() {}, toolsCtx: {} };
}

(async () => {
  // ================================================== 1. chemin RAPIDE (ops)
  {
    const root = mkProjet();
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'p73gh-'));
    const abs = path.join(root, '.github');
    const r = ops.remove(abs, '.github', { approve: false, home, sessionId: 's1', root,
      cls: 'project' });
    check('B1 le plan est produit AVANT d agir (dossier, 1 fichier, taille)',
      r.status === 'EN_ATTENTE' && r.code === 'needs_approval' && r.plan && r.plan.kind === 'dir' &&
      r.plan.count === 1 && r.plan.bytes > 0 && /dossier ".github"/.test(r.approval),
      JSON.stringify({ code: r.code, plan: r.plan }));
    check('B2 sans approbation, RIEN n a ete supprime', fs.existsSync(abs));

    const r2 = ops.remove(abs, '.github', { approve: true, home, sessionId: 's1', root, cls: 'project' });
    check('B3 le dossier RECURSIF est supprime et la verification disque le confirme',
      r2.ok && r2.status === 'TERMINE' && !fs.existsSync(abs) && r2.facts.deleted.length === 1,
      JSON.stringify({ ok: r2.ok, status: r2.status, facts: r2.facts }));
    check('B4 la corbeille contient une copie restaurable (dossier + manifeste)',
      !!(r2.__dir && fs.existsSync(path.join(r2.__dir, 'payload', 'workflows', 'ci.yml')) &&
        fs.existsSync(path.join(r2.__dir, 'manifest.json'))),
      JSON.stringify(r2.__dir));
    const rest = ops.restore(r2.__dir);
    check('B5 restauration : le dossier revient a l identique',
      rest.ok && fs.existsSync(path.join(root, '.github', 'workflows', 'ci.yml')));
  }

  // ============================================ 2. cible PROTEGEE (.git)
  {
    const root = mkProjet();
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'p73gh-'));
    const abs = path.join(root, '.git');
    const r = ops.remove(abs, '.git', { approve: false, home, sessionId: 's1', root, cls: 'protected' });
    check('B6 CONTROLE : ".git" exige une confirmation distincte',
      r.status === 'EN_ATTENTE' && r.code === 'needs_protected_confirmation', JSON.stringify({ code: r.code }));
    check('B7 CONTROLE NEGATIF : sans confirmation, ".git" est TOUJOURS la', fs.existsSync(abs));
    const r2 = ops.remove(abs, '.git', { approve: true, confirmProtected: true, home,
      sessionId: 's1', root, cls: 'protected' });
    check('B8 AVEC confirmation + approbation, la meme cible est supprimee (c est la protection qui bloque)',
      r2.status === 'TERMINE' && !fs.existsSync(abs),
      JSON.stringify({ code: r2.code, status: r2.status }));
  }

  // ============================================ 3. la RACINE ne se supprime pas
  {
    const root = mkProjet();
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'p73gh-'));
    const r = ops.remove(root, '.', { approve: true, home, sessionId: 's1', root, cls: 'project' });
    check('B9 la racine du projet est refusee, meme approuvee',
      !r.ok && r.code === 'protected' && fs.existsSync(root), JSON.stringify({ code: r.code }));
  }

  // ============================ 4. OUTIL delete (chemin modele) : MEME code
  {
    const root = mkProjet();
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'p73gh-'));
    const ctx = ctxPour(root, home);
    const r = await tools.executeTool(ctx, 'delete', { file: '.github' }, { preApproved: true });
    const supprime = !fs.existsSync(path.join(root, '.github'));
    check('B10 l OUTIL delete supprime un DOSSIER recursif (plus de "not_file")',
      r.status !== 'error' && supprime, JSON.stringify({ status: r.status, code: r.code, reason: String(r.reason || '').slice(0, 120) }));
    {
      // La corbeille doit contenir le dossier supprime (copie restaurable).
      const trashRoot = path.join(home, 'agent', 'trash');
      let trouve = false;
      try {
        for (const s of fs.readdirSync(trashRoot)) {
          for (const id of fs.readdirSync(path.join(trashRoot, s))) {
            if (fs.existsSync(path.join(trashRoot, s, id, 'payload', 'workflows'))) trouve = true;
          }
        }
      } catch (_) { trouve = false; }
      check('B11 l outil passe par la MEME corbeille restaurable',
        r.status === 'done' && trouve && /Point de retour/.test(JSON.stringify(r.call || {})),
        JSON.stringify({ status: r.status, trouve, res: String((r.call && r.call.result) || '').slice(0, 120) }));
    }
  }

  // ============================ 5. OUTIL delete : refus .git sans confirmation
  {
    const root = mkProjet();
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'p73gh-'));
    const ctx = ctxPour(root, home);
    const r = await tools.executeTool(ctx, 'delete', { file: '.git' }, { preApproved: true });
    check('B12 CONTROLE NEGATIF : l outil REFUSE ".git" sans confirmation',
      r.status === 'error' && /confirm/i.test(String(r.code) + ' ' + String(r.reason || '')),
      JSON.stringify({ status: r.status, code: r.code, reason: String(r.reason || '').slice(0, 120) }));
    check('B13 et le dossier .git est intact', fs.existsSync(path.join(root, '.git', 'HEAD')));

    const r2 = await tools.executeTool(ctx, 'delete', { file: '.git', confirmProtected: true }, { preApproved: true });
    check('B14 avec confirmation explicite, l outil traite la cible protegee',
      r2.status !== 'error' || !/confirm/i.test(String(r2.code || '')),
      JSON.stringify({ status: r2.status, code: r2.code }));
  }

  // ============================ 6. protection "lu pendant la session" gardee
  {
    const root = mkProjet();
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'p73gh-'));
    const ctx = ctxPour(root, home);
    const r = await tools.executeTool(ctx, 'delete', { file: 'README.md' }, { preApproved: true });
    check('B15 la protection "fichier non lu" est conservee (aucune suppression aveugle)',
      r.status === 'error' && r.code === 'not_read' && fs.existsSync(path.join(root, 'README.md')),
      JSON.stringify({ code: r.code }));
    // ... et apres lecture, la suppression passe (meme implementation).
    const rd = await tools.executeTool(ctx, 'read', { file: 'README.md' }, { preApproved: true });
    const r2 = await tools.executeTool(ctx, 'delete', { file: 'README.md' }, { preApproved: true });
    check('B16 apres lecture, la suppression du fichier passe (plan + corbeille)',
      rd.status !== 'error' && r2.status !== 'error' && !fs.existsSync(path.join(root, 'README.md')),
      JSON.stringify({ read: rd.status, readCode: rd.code, del: r2.status, code: r2.code,
        reason: String(r2.reason || '').slice(0, 160), readFiles: JSON.stringify(ctx.session.meta.readFiles) }));
  }

  console.log('');
  console.log('P73 suppression unifiee : ' + pass + ' checks passed, ' + fails.length + ' failed');
  for (const f of fails) console.log('  FAIL ' + f);
  process.exit(fails.length ? 1 : 0);
})().catch((e) => {
  console.log('FAIL harness :: ' + String((e && e.stack) || e).slice(0, 600));
  process.exit(1);
});
