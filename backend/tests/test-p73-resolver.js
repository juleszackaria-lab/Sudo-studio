#!/usr/bin/env node
/**
 * SUDO STUDIO - P73-B7 : RESOLVEUR DE CIBLE (20 cas).
 *
 * Cause racine D2 : "supprime le dossier github" ne trouvait RIEN, parce que
 * .github commence par un point et que le resolveur ne tolerait pas ce prefixe.
 * Le resolveur doit maintenant :
 *   - tolerer un nom donne SANS son point initial ("github" -> ".github") ;
 *   - rester EXACT (aucune correspondance approximative : "hub" ne trouve rien) ;
 *   - refuser de choisir quand deux cibles correspondent (ambiguous) ;
 *   - ne jamais sortir du projet (outside), ni proposer une cible protegee
 *     comme si c'etait un fichier ordinaire.
 *
 * ASCII only. Duree attendue : < 1 s.
 */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const paths = require(path.join(__dirname, '..', '..', 'sudo-agent', 'src', 'p70', 'paths.js'));

let pass = 0;
const fails = [];
function check(name, cond, detail) {
  if (cond) { pass += 1; console.log('ok - ' + name); }
  else { fails.push(name + (detail ? ' :: ' + detail : '')); console.log('FAIL ' + name + (detail ? ' :: ' + detail : '')); }
}

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'p73r-'));
function mk(p, content) {
  const abs = path.join(root, p);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content || 'x');
}
mk('README.md', '# r\n');
mk('docs/a.md');
mk('docs/b/c.md');
mk('src/app.js');
mk('.github/workflows/ci.yml');
mk('.gitlab/ci.yml');
mk('amb1/x.txt');
mk('amb2/x.txt');
mk('notes perso.txt');
mk('café.md');
fs.mkdirSync(path.join(root, '.git'), { recursive: true });
fs.writeFileSync(path.join(root, '.git', 'HEAD'), 'ref\n');

function R(t) { return paths.resolve(root, t); }

// 1-6 : chemins explicites et casse
check('1 chemin exact (fichier)', R('README.md').ok && R('README.md').rel === 'README.md' && R('README.md').dir === false);
check('2 casse differente acceptee', R('readme.md').ok && R('readme.md').rel === 'README.md');
check('3 chemin imbrique', R('docs/b/c.md').ok && R('docs/b/c.md').rel === 'docs/b/c.md');
check('4 dossier explicite', R('docs').ok && R('docs').dir === true);
check('5 separateur Windows accepte', R('docs\\a.md').ok && R('docs\\a.md').rel === 'docs/a.md');
check('6 "./" en tete ignore', R('./README.md').ok && R('./README.md').rel === 'README.md');

// 7-10 : la tolerance P73 (nom sans point initial)
check('7 "github" trouve .github (cause racine D2)', R('github').ok && R('github').rel === '.github' && R('github').dir === true);
check('8 "GITHUB" majuscules trouve aussi', R('GITHUB').ok && R('GITHUB').rel === '.github');
check('9 ".github" exact fonctionne toujours', R('.github').ok && R('.github').rel === '.github');
check('10 "gitlab" trouve .gitlab', R('gitlab').ok && R('gitlab').rel === '.gitlab');

// 11-12 : nom de base unique hors racine, et extension implicite NON devinee
check('11 nom de base unique resolu (app.js -> src/app.js)', R('app.js').ok && R('app.js').rel === 'src/app.js');
check('12 pas de devinette d extension (a -> absent)', R('a').reason === 'absent');

// 13-16 : echecs honnetes
check('13 cible absente -> raison "absent" + suggestions',
  R('zzz.md').ok === false && R('zzz.md').reason === 'absent' && Array.isArray(R('zzz.md').suggestions));
check('14 deux cibles possibles -> "ambiguous", aucun choix fait',
  R('x.txt').reason === 'ambiguous');
check('15 hors projet refuse', R('../etc').reason === 'outside');
check('16 cible vide -> "no_target" (on demande, on ne devine pas)', R('').reason === 'no_target');

// 17-20 : cas reels du terrain
check('17 fichier avec espace', R('notes perso.txt').ok && R('notes perso.txt').rel === 'notes perso.txt');
check('18 fichier accentue', R('café.md').ok);
check('19 dossier protege signale comme tel', R('.git').ok && R('.git').cls === 'protected');
check('20 dossier avec slash final', R('docs/').ok && R('docs/').dir === true);

// Controles NEGATIFS : la tolerance ne doit pas devenir approximative.
check('N1 CONTROLE NEGATIF : "hub" ne trouve pas .github', R('hub').reason === 'absent',
  JSON.stringify(R('hub')));
check('N2 CONTROLE NEGATIF : "ithu" ne trouve pas .gitlab', R('ithu').reason === 'absent',
  JSON.stringify(R('ithu')));
check('N3 CONTROLE NEGATIF : "READM" ne trouve pas README.md', R('READM').ok === false,
  JSON.stringify(R('READM')));

console.log('P73 resolveur de cible : ' + pass + ' checks passed, ' + fails.length + ' failed');
for (const f of fails) console.log('  FAIL ' + f);
try { fs.rmSync(root, { recursive: true, force: true }); } catch (_) {}
process.exit(fails.length ? 1 : 0);
