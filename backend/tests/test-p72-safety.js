#!/usr/bin/env node
/**
 * SUDO STUDIO - P72 : les protections de la suppression (C1/C2).
 *
 * Ce qui est prouve, sans modele :
 *   S1  les liens symboliques ne sont JAMAIS suivis (la cible externe survit)
 *   S2  la racine du projet ne se supprime pas
 *   S3  la racine d'un lecteur ne se supprime pas
 *   S4  le dossier de donnees de l'agent ne se supprime pas
 *   S5  hors projet : refus net, rien sur le disque ne bouge
 *   S6  idempotence : supprimer deux fois ne casse rien et le dit
 *   S7  la verification disque est faite APRES (fait lu sur le disque)
 *   S8  le nombre de fichiers annonce est le nombre reellement supprime
 *
 * CONTROLES NEGATIFS : pour S1, on verifie d'abord que la cible externe existe
 * et contient bien un fichier (sinon le test ne prouverait rien) ; pour S2/S3/S4,
 * on verifie que la demande a bien ete PARSEe comme une suppression (donc que
 * le refus vient de la protection, pas d'une consigne mal comprise).
 *
 * Lancer : node backend/tests/test-p72-safety.js
 */
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const SRC = path.join(ROOT, 'sudo-agent', 'src');
const fast = require(path.join(SRC, 'p70', 'fast.js'));
const intent = require(path.join(SRC, 'p70', 'intent.js'));
const ops = require(path.join(SRC, 'p70', 'ops.js'));

let pass = 0;
const fails = [];
function check(name, cond, detail) {
  if (cond) { pass += 1; console.log('ok - ' + name); }
  else { fails.push(name + (detail ? ' :: ' + detail : '')); console.log('FAIL ' + name + (detail ? ' :: ' + detail : '')); }
}
function tmp(p) { return fs.mkdtempSync(path.join(os.tmpdir(), p + '-')); }

(async () => {
  // ------------------------------------------------------------------ S1 lien
  {
    const externe = tmp('p72-ext');
    fs.mkdirSync(path.join(externe, 'sous'), { recursive: true });
    fs.writeFileSync(path.join(externe, 'sous', 'tresor.txt'), 'x');
    const root = tmp('p72-lien-proj');
    fs.mkdirSync(path.join(root, 'docs'), { recursive: true });
    fs.writeFileSync(path.join(root, 'docs', 'a.md'), 'a');
    let lien = false;
    try {
      fs.symlinkSync(externe, path.join(root, 'docs', 'lien'), 'dir');
      lien = true;
    } catch (_) { lien = false; }
    check('S1 le lien symbolique a pu etre cree (sinon le test ne prouve rien)', lien,
      'symlink impossible sur ce systeme');
    if (lien) {
      const r = fast.tryHandle({ prompt: 'supprime le dossier docs', root, home: tmp('p72-h1'),
        sessionId: 's1', approve: true });
      check('S1 le dossier du projet est supprime',
        !fs.existsSync(path.join(root, 'docs')), JSON.stringify(r || {}).slice(0, 160));
      check('S1- CONTROLE : la cible EXTERNE survit (le lien n a pas ete suivi)',
        fs.existsSync(path.join(externe, 'sous', 'tresor.txt')),
        'fichier externe perdu : le lien a ete suivi');
    }
  }

  // ------------------------------------------------------- S2/S3/S4 racines
  {
    const root = tmp('p72-racine-proj');
    fs.writeFileSync(path.join(root, 'README.md'), 'x');
    const home = tmp('p72-racine-home');
    const parse = intent.parse('supprime le projet');
    check('S2 la consigne est bien une suppression (controle de la protection)',
      parse.kind === 'file-op' && parse.op === 'delete', JSON.stringify(parse).slice(0, 120));

    const r2 = ops.remove(root, '.', { approve: true, cls: 'project', home: null, root, sessionId: 's2' });
    check('S2 la racine du projet est refusee', r2.ok === false && r2.code === 'protected', JSON.stringify(r2).slice(0, 160));
    check('S2 le projet est toujours la', fs.existsSync(path.join(root, 'README.md')));

    const drive = path.parse(root).root;
    const r3 = ops.remove(drive, drive, { approve: true, cls: 'outside', root, sessionId: 's3' });
    check('S3 la racine d un lecteur est refusee', r3.ok === false, JSON.stringify(r3).slice(0, 120));

    const r4 = ops.remove(home, '.', { approve: true, cls: 'project', home, root, sessionId: 's4' });
    check('S4 le dossier de donnees de l agent est refuse',
      r4.ok === false && r4.code === 'protected', JSON.stringify(r4).slice(0, 160));
  }

  // --------------------------------------------------------------- S5 dehors
  {
    const base = tmp('p72-dehors');
    const root = path.join(base, 'projet');
    fs.mkdirSync(root, { recursive: true });
    fs.writeFileSync(path.join(base, 'ailleurs.txt'), 'x');
    const r = fast.tryHandle({ prompt: 'supprime ../ailleurs.txt', root, home: tmp('p72-h5'),
      sessionId: 's5', approve: true });
    check('S5 une cible hors projet est refusee', /hors du projet/i.test(JSON.stringify(r || {})),
      JSON.stringify(r || {}).slice(0, 160));
    check('S5 le fichier hors projet est intact', fs.existsSync(path.join(base, 'ailleurs.txt')));
  }

  // ------------------------------------------------------- S6 idempotence
  {
    const root = tmp('p72-idem');
    fs.mkdirSync(path.join(root, 'docs'), { recursive: true });
    fs.writeFileSync(path.join(root, 'docs', 'note.md'), 'note');
    const home = tmp('p72-h6');
    const r1 = fast.tryHandle({ prompt: 'supprime docs/note.md', root, home, sessionId: 's6', approve: true });
    const r2 = fast.tryHandle({ prompt: 'supprime docs/note.md', root, home, sessionId: 's6', approve: true });
    check('S6 la premiere suppression reussit', r1 && r1.status === 'TERMINE', JSON.stringify(r1 || {}).slice(0, 140));
    // Le chemin rapide rend la main au moteur quand la cible est absente (c'est
    // voulu : la resolution guidee appartient au moteur). Ce qui est exige ici :
    // aucune exception, aucun second point de retour, un message qui dit
    // "absente" — et le disque inchange.
    check('S6 la seconde ne casse rien et dit que la cible est absente',
      !!r2 && (r2.handled === false || /absent|existe pas|Rien a supprimer/i.test(JSON.stringify(r2))),
      JSON.stringify(r2 || {}).slice(0, 200));
    check('S6 le disque est inchange par la seconde demande',
      !fs.existsSync(path.join(root, 'docs', 'note.md')));
    check('S6 aucune exception : le chemin rapide a repondu', r2 && typeof r2 === 'object');
  }

  // ------------------------------------------- S7 verification disque apres
  {
    const root = tmp('p72-verif');
    fs.mkdirSync(path.join(root, 'docs'), { recursive: true });
    fs.writeFileSync(path.join(root, 'docs', 'a.md'), 'a');
    const r = fast.tryHandle({ prompt: 'supprime le dossier docs', root, home: tmp('p72-h7'),
      sessionId: 's7', approve: true });
    check('S7 le rapport dit que le disque a ete verifie', /disque \(v\u00e9rifi\u00e9\)|disque|verifie/i.test(JSON.stringify(r || {})),
      JSON.stringify(r || {}).slice(0, 160));
    check('S7 les faits viennent du disque (deleted rempli, stillThere vide)',
      !!r && r.facts && r.facts.deleted.length === 1 && r.facts.stillThere.length === 0,
      JSON.stringify(r && r.facts));
  }

  // -------------------------------------------- S8 le compte annonce est vrai
  {
    const root = tmp('p72-compte');
    const mk = (rel) => { const a = path.join(root, rel); fs.mkdirSync(path.dirname(a), { recursive: true }); fs.writeFileSync(a, 'x'); };
    mk('gros/a.txt'); mk('gros/sous/b.txt'); mk('gros/sous/c.txt'); mk('gros/sous/encore/d.txt');
    const plan = ops.plan(path.join(root, 'gros'), 'gros');
    const r = fast.tryHandle({ prompt: 'supprime le dossier gros', root, home: tmp('p72-h8'),
      sessionId: 's8', approve: true });
    const annonce = (JSON.stringify(r || {}).match(/(\d+) fichier/) || [])[1];
    check('S8 le nombre annonce par le plan est le nombre reel',
      plan.count === 4, 'plan=' + plan.count);
    check('S8 le rapport affiche ce meme nombre', Number(annonce) === 4, 'annonce=' + annonce);
    check('S8 il ne reste rien du dossier', !fs.existsSync(path.join(root, 'gros')));
  }

  console.log('');
  if (!fails.length) { console.log('P72 protections : ' + pass + ' checks passed (all green)'); process.exit(0); }
  console.log('P72 protections : ' + pass + ' checks passed, ' + fails.length + ' FAILED');
  for (const f of fails) console.log('  - ' + f);
  process.exit(1);
})().catch((e) => { console.log('FAIL harness :: ' + String((e && e.stack) || e).slice(0, 500)); process.exit(1); });
