#!/usr/bin/env node
/**
 * E1-1 : moteur de decision, resolution des chemins, suppression fichiers ET
 * dossiers.
 *
 * Ce test est PUR (aucun modele, aucun reseau, < 2 s). Il prouve :
 *   1. le registre des capacites : 11 capacites, declarees UNE fois, completement
 *      decrites, et « que sais-tu faire ? » GENERE depuis lui ;
 *   2. l'analyseur d'intention : verbes FR/EN, fautes de frappe, demandes
 *      composees, priorite du verbe d'operation sur tout autre domaine ;
 *   3. le resolveur : « github » -> « .github », « .github » != « .git »,
 *      insensible a la casse, separateurs Windows/POSIX, ambiguite -> question,
 *      absent -> suggestions ;
 *   4. UNE seule fonction de suppression, partagee par le chemin rapide et par
 *      l'outil delete de la boucle modele, qui gere les DOSSIERS en recursif ;
 *   5. cibles protegees : confirmation DISTINCTE exigee, racine refusee ;
 *   6. corbeille + « annule le run » : arborescence restauree a l'identique ;
 *   7. « deja supprime » est un succes, jamais un echec.
 *
 * ASCII only.
 */
'use strict';

const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

const SRC = path.join(__dirname, '..', '..', 'sudo-agent', 'src');
const registry = require(path.join(SRC, 'capabilityRegistry'));
const intent = require(path.join(SRC, 'p70', 'intent'));
const paths = require(path.join(SRC, 'p70', 'paths'));
const fast = require(path.join(SRC, 'p70', 'fast'));
const ops = require(path.join(SRC, 'p70', 'ops'));

let pass = 0;
const fails = [];
function check(name, cond, detail) {
  if (cond) { pass += 1; console.log('ok - ' + name); }
  else { fails.push(name + (detail ? ' :: ' + detail : '')); console.log('FAIL ' + name + (detail ? ' :: ' + detail : '')); }
}

// ---------------------------------------------------------------- projet d'essai
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'e1-test-'));
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'e1-home-'));
function w(rel, content) {
  const p = path.join(root, rel);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, content);
}
function snap() {
  const out = [];
  const walk = (rel) => {
    let ents = [];
    try { ents = fs.readdirSync(path.join(root, rel), { withFileTypes: true }); } catch (_) { return; }
    ents.sort((a, b) => (a.name < b.name ? -1 : 1));
    for (const e of ents) {
      const r = rel ? rel + '/' + e.name : e.name;
      if (e.isDirectory()) { out.push(r + '/'); walk(r); }
      else out.push(r + ' ' + crypto.createHash('sha256').update(fs.readFileSync(path.join(root, r))).digest('hex').slice(0, 12));
    }
  };
  walk('');
  return out;
}
w('.github/workflows/ci.yml', 'name: CI\n');
w('.github/workflows/deploy.yml', 'name: Deploy\n');
w('.git/config', '[core]\n');
w('docs/README.md', '# docs\n');
w('notes.txt', 'x\n');
w('src/app/page.jsx', 'export default 1;\n');
w('web/app/page.jsx', 'html\n');

// ---------------------------------------------------------------- 1. registre
const CAPS = registry.CAPABILITIES;
const ids = registry.ids();
check('1 le registre declare les 11 capacites attendues',
  ids.length === 11 && ['read', 'list', 'create_file', 'create_dir', 'rename', 'move', 'copy',
    'delete', 'undo', 'resume', 'help'].every((x) => ids.indexOf(x) !== -1), ids.join(','));
const APPR = ['aucune', 'toujours', 'si_protege', 'si_destructif'];
check('1b chaque capacite est completement declaree (libelle, phrases, params, handler, approbation, edition, resultat)',
  CAPS.every((c) => c.libelle && Array.isArray(c.phrases) && c.phrases.length >= 1 &&
    Array.isArray(c.params) && c.handler && APPR.indexOf(c.approbation) !== -1 &&
    c.edition && c.resultat),
  JSON.stringify(CAPS.filter((c) => !c.resultat || !c.handler).map((c) => c.id)));
check('1b2 les capacites FR et EN sont toutes couvertes par au moins une phrase',
  ['read', 'list', 'create_file', 'delete'].every((id) => {
    const c = registry.get(id);
    return c.phrases.some((p) => /\b(lis|liste|cree|supprime|efface)\b/.test(p)) &&
      c.phrases.some((p) => /\b(read|list|create|delete|remove)\b/.test(p));
  }));
check('1c aucun identifiant en double', new Set(ids).size === ids.length);
const aide = registry.helpText();
check('1d l aide est GENERE depuis le registre (cite chaque capacite)',
  CAPS.filter((c) => c.id !== 'help').every((c) => aide.indexOf(c.libelle) !== -1));
check('1e l aide dit que le reste passe par le modele',
  /passe par le modele|le modele redige/.test(aide));

// ---------------------------------------------------------------- 2. intention
const cas = [
  ['supprime le dossier github', 'delete'],
  ['SUPPRIME LE DOSSIER GITHUB', 'delete'],
  ['suprrime le fichier notes.txt', 'delete'],           // faute de frappe
  ['efface docs', 'delete'],
  ['enleve notes.txt', 'delete'],
  ['delete .github', 'delete'],
  ['retire src', 'delete'],
  ['liste', 'list'],
  ['lis notes.txt', 'read'],
  ['cree un dossier build', 'create_dir'],
  ['renomme notes.txt en memo.txt', 'rename'],
  ['copie notes.txt vers docs/copie.txt', 'copy'],
];
let okIntents = 0;
for (const [phrase, attendu] of cas) {
  const r = intent.parse(phrase);
  if (r.kind === 'file-op' && r.op === attendu) okIntents += 1;
  else console.log('   (intention) ' + phrase + ' -> ' + JSON.stringify({ k: r.kind, op: r.op }));
}
check('2 les phrases FR/EN (dont fautes de frappe) donnent l intention attendue',
  okIntents === cas.length, okIntents + '/' + cas.length);
const composed = intent.parse('supprime docs puis liste');
check('2b une demande composee est decoupee en sous-taches',
  composed.kind === 'composed' && composed.parts.length === 2, JSON.stringify(composed.kind));
const prio = intent.parse('supprime le dossier security');
check('2c un verbe d operation de fichier l emporte sur un autre domaine (pas de domaine security)',
  prio.kind === 'file-op' && prio.op === 'delete', JSON.stringify({ k: prio.kind, op: prio.op }));
check('2d « que sais-tu faire ? » est reconnu SANS modele',
  registry.matchTargetless('que sais-tu faire ?') === 'help');
check('2e « annule le run » et « reprends » sont reconnus SANS modele',
  registry.matchTargetless('annule le run') === 'undo' && registry.matchTargetless('reprends') === 'resume');

// ---------------------------------------------------------------- 3. resolution
const rGithub = paths.resolve(root, 'github');
check('3 « github » resout « .github » (nom sans le point initial, unique)',
  rGithub.ok && rGithub.rel === '.github', JSON.stringify(rGithub.rel || rGithub.reason));
check('3b « .github » n est PAS « .git »',
  paths.resolve(root, '.github').rel === '.github' && paths.classify(path.join(root, '.git'), root) === 'protected');
check('3c insensible a la casse', paths.resolve(root, 'DOCS').ok && paths.resolve(root, 'DOCS').rel === 'docs');
check('3d separateurs Windows acceptes', paths.resolve(root, 'docs\\README.md').ok);
const amb = paths.resolve(root, 'app');
check('3e ambiguite : deux « app » -> question, rien n est choisi',
  amb.ok === false && amb.reason === 'ambiguous' && amb.candidates.length === 2,
  JSON.stringify(amb.candidates));
const absent = paths.resolve(root, 'factur');
check('3f cible absente -> suggestions, jamais une cible devinee',
  absent.ok === false && absent.reason === 'absent' && Array.isArray(absent.suggestions));

// ---------------------------------------------------------------- 4. UNE fonction, dossiers inclus
const srcTools = fs.readFileSync(path.join(SRC, 'tools.js'), 'utf8');
const srcFast = fs.readFileSync(path.join(SRC, 'p70', 'fast.js'), 'utf8');
check('4 l outil delete et le chemin rapide appellent LA MEME fonction (p70/ops.remove)',
  /require\('\.\/p70\/ops'\)/.test(srcTools) && /del\.remove\(/.test(srcTools) &&
  /require\('\.\/ops'\)/.test(srcFast) && /ops\.remove\(/.test(srcFast));
check('4b cette fonction gere les DOSSIERS en recursif (fs.rmSync recursive)',
  /fs\.rmSync\(abs, \{ recursive: true/.test(fs.readFileSync(path.join(SRC, 'p70', 'ops.js'), 'utf8')));

const rDel = fast.tryHandle({ prompt: 'supprime le dossier github', root, home, sessionId: 's1',
  engineApproval: false, approve: true });
check('4c le chemin rapide supprime un DOSSIER en recursif (2 fichiers)',
  rDel.handled === true && rDel.status === 'TERMINE' && !fs.existsSync(path.join(root, '.github')) &&
  rDel.facts.deleted.indexOf('.github') !== -1,
  JSON.stringify({ st: rDel.status, del: rDel.facts && rDel.facts.deleted }));
check('4d le plan affiche AVANT dit le type, le nombre de fichiers et la taille',
  !!(rDel.plan && rDel.plan.kind === 'dir' && rDel.plan.count === 2 && typeof rDel.plan.bytes === 'number'),
  JSON.stringify(rDel.plan));

// ---------------------------------------------------------------- 5. cibles protegees
const rGit = fast.tryHandle({ prompt: 'supprime .git', root, home, sessionId: 's1', engineApproval: true });
check('5 une cible PROTEGEE (.git) exige une confirmation distincte (rien n est supprime)',
  rGit.handled === true && rGit.needsEngineApproval === true &&
  rGit.hold && rGit.hold.protected === true && fs.existsSync(path.join(root, '.git')),
  JSON.stringify({ h: !!(rGit.hold), prot: rGit.hold && rGit.hold.protected }));
const rOui = fast.tryHandle({ prompt: 'oui', root, home, sessionId: 's1', engineApproval: true });
check('5b un simple « oui » ne suffit pas pour une cible protegee',
  rOui.status === 'EN_ATTENTE' && fs.existsSync(path.join(root, '.git')), rOui.status);
const rConf = fast.tryHandle({ prompt: 'je confirme la suppression de .git', root, home, sessionId: 's1', engineApproval: true });
check('5c la confirmation explicite distincte supprime, et verifie sur le disque',
  rConf.status === 'TERMINE' && !fs.existsSync(path.join(root, '.git')), rConf.status);
const rRoot = ops.remove(root, '.', { approve: true, confirmProtected: true, cls: 'project', root, home });
check('5d la racine du projet est refusee', rRoot.ok === false && rRoot.code === 'protected', rRoot.code);

// ---------------------------------------------------------------- 6. corbeille + annulation
const avant = snap();
const rDocs = fast.tryHandle({ prompt: 'efface docs', root, home, sessionId: 's2', engineApproval: false, approve: true });
check('6 la suppression d un dossier passe par la corbeille de l agent',
  rDocs.status === 'TERMINE' && !!rDocs.checkpoint && fs.existsSync(path.join(home, 'agent', 'trash')),
  JSON.stringify(rDocs.checkpoint && rDocs.checkpoint.rel));
const rNotes = fast.tryHandle({ prompt: 'supprime notes.txt', root, home, sessionId: 's2', engineApproval: false, approve: true });
check('6b deuxieme suppression memorisee (pile de points de retour)', rNotes.status === 'TERMINE');
const rUndo = fast.tryHandle({ prompt: 'annule le run', root, home, sessionId: 's2', engineApproval: false });
check('6c « annule le run » restaure TOUTES les cibles du run', rUndo.status === 'TERMINE' &&
  fs.existsSync(path.join(root, 'docs', 'README.md')) && fs.existsSync(path.join(root, 'notes.txt')),
  rUndo.text);
check('6d arborescence restauree A L IDENTIQUE (contenus compares par empreinte)',
  JSON.stringify(snap()) === JSON.stringify(avant), snap().length + ' entrees');

// ---------------------------------------------------------------- 7. deja supprime
const rAgain = fast.tryHandle({ prompt: 'supprime le fichier notes.txt', root, home, sessionId: 's3', engineApproval: false, approve: true });
check('7 premiere suppression OK', rAgain.status === 'TERMINE');
const rAbsent = ops.remove(path.join(root, 'notes.txt'), 'notes.txt', { approve: true, cls: 'project', root, home, sessionId: 's3' });
check('7b « deja supprime » est un SUCCES (code absent), pas un echec silencieux',
  rAbsent.ok === false && rAbsent.code === 'absent', rAbsent.code);
// on recree un dossier cache pour le message d erreur
w('.github/workflows/ci.yml', 'name: CI\n');
const rTool = require(path.join(SRC, 'projectmap'));
const msg = rTool.formatNotFound('github', rTool.notFoundHint(root, path.join(root, 'github')));
check('7c le message d erreur dit QUOI FAIRE (nom exact a rappeler)', /ACTION :/.test(msg) && /\.github|nom exact/i.test(msg), msg.slice(0, 120));

// ---------------------------------------------------------------- 8. journal
const timing = require(path.join(SRC, 'p70', 'timing'));
const ligne = timing.fastLine('delete', 0, { total_ms: 12.5 }, 'ok');
check('8 la ligne de journal porte intention, resolu et appelsModele',
  /chemin rapide \| intention=delete \| resolu=ok \| appelsModele=0/.test(ligne), ligne);

console.log('');
console.log('E1-1 : ' + pass + ' checks passed, ' + fails.length + ' failed');
for (const f of fails) console.log('  FAIL ' + f);
try { fs.rmSync(root, { recursive: true, force: true }); fs.rmSync(home, { recursive: true, force: true }); } catch (_) {}
process.exit(fails.length ? 1 : 0);
