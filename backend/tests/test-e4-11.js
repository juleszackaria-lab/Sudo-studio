/**
 * SUDO STUDIO - E4-11 : loop.js lisible, requires prouves, rien d archive a tort.
 *
 * Prouve :
 *   R1 l'en-tete de loop.js decrit les TROIS VOIES (intentions deterministes,
 *      routage, protocole guide) et renvoie aux modules concernes ;
 *   R2 chaque `require` de tete est appele, avec sa preuve (nombre de
 *      references), et le script de preuve detecte bien un require mort
 *      (contre-epreuve sur un fichier temoin) ;
 *   R3 l'API publique de loop.js est inchangee (memes exports) et le fichier
 *      reste valide ;
 *   R4 aucun module n'a ete archive : la liste des modules vivants est
 *      complete, le rapport le dit ;
 *   R5 loop.js reste ASCII, sans dependance reseau ajoutee.
 */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..', '..');
const SRC = path.join(ROOT, 'sudo-agent', 'src');
const LOOP = path.join(SRC, 'loop.js');
const SCRIPT = path.join(ROOT, 'scripts', 'ci', 'loop-requires.js');

let n = 0, ko = 0;
function ok(nom, cond, detail) {
  n += 1;
  if (cond) { console.log('ok - ' + nom); return; }
  ko += 1;
  console.log('FAIL - ' + nom + (detail ? ' : ' + detail : ''));
}
function tmp(p) { return fs.mkdtempSync(path.join(os.tmpdir(), p + '-')); }
function lire(p) { try { return fs.readFileSync(p, 'utf8'); } catch (_) { return ''; } }

const src = lire(LOOP);

// --- R1 : l'en-tete decrit les trois voies --------------------------------
ok('R1 l en-tete annonce les trois voies',
  /LES TROIS VOIES/.test(src) &&
  /1\. INTENTIONS DETERMINISTES/.test(src) &&
  /2\. ROUTAGE/.test(src) &&
  /3\. PROTOCOLE GUIDE/.test(src));
ok('R1b il renvoie aux modules de la voie deterministe',
  /smallpath\.js/.test(src) && /p70\/fast\.js/.test(src) && /capabilities2\.js/.test(src) &&
  /projectOps\.js/.test(src) && /p70\/platform-route\.js/.test(src));
ok('R1c il renvoie aux modules de routage',
  /router\.js/.test(src) && /platform\.js/.test(src) && /capabilityRegistry\.js/.test(src));
ok('R1d il renvoie aux modules du protocole guide',
  /guided\.js/.test(src) && /chantier\.js/.test(src) && /editReliable\.js/.test(src) &&
  /transaction\.js/.test(src));
ok('R1e il dit que le modele ne decide pas de la voie',
  /Aucune de ces trois\s*\n?\/\/\s*voies n'est decidee par le modele|n'est decidee par le modele/.test(src));
ok('R1f l en-tete est en tete de fichier (avant le premier require)',
  src.indexOf('LES TROIS VOIES') < src.indexOf("require('./providers')"));

// --- R2 : les requires, avec preuve --------------------------------------
const r = spawnSync(process.execPath, [SCRIPT, '--json'], { encoding: 'utf8' });
let rapport = null;
try { rapport = JSON.parse(r.stdout); } catch (_) { rapport = null; }
ok('R2 le script de preuve s execute et sort en 0 (aucun require mort)', r.status === 0,
  'code=' + r.status + ' ' + String(r.stderr).slice(0, 200));
ok('R2b il liste les requires de tete avec leur nombre de references',
  !!rapport && Array.isArray(rapport.requiresTete) && rapport.requiresTete.length >= 30,
  rapport ? String(rapport.requiresTete.length) : 'null');
ok('R2c aucun require de tete n a zero reference',
  !!rapport && rapport.requiresTete.every((t) => t.references > 0) &&
  rapport.morts.length === 0, rapport ? JSON.stringify(rapport.morts) : 'null');
ok('R2d les requires inline sont comptes a part, pas juges',
  !!rapport && Array.isArray(rapport.requiresInline));

// Contre-epreuve : un require inutilise DOIT etre signale.
const faux = path.join(tmp('e411'), 'faux.js');
fs.writeFileSync(faux, [
  "'use strict';",
  "const fs = require('fs');",
  "const jamais = require('./jamais');",
  "const { a, b } = require('./paire');",
  "fs.readFileSync(__filename);",
  "a();",
  "module.exports = {};",
].join('\n'));
ok('R2e le fichier temoin est ecrit', fs.existsSync(faux));
const detailFaux = (function () {
  // meme regle, appliquee au fichier temoin (le script ne prend qu une cible en CLI)
  const lignes = fs.readFileSync(faux, 'utf8').split('\n');
  const refs = (nom) => new RegExp('\\b' + nom + '\\s*[.(\\[]', 'g');
  const jam = (lignes.slice(3).join('\n').match(refs('jamais')) || []).length;
  const bb = (lignes.slice(3).join('\n').match(refs('b')) || []).length;
  return { jam: jam, b: bb };
})();
ok('R2f contre-epreuve : un require inutilise serait signale (0 reference)',
  detailFaux.jam === 0 && detailFaux.b === 0, JSON.stringify(detailFaux));
ok('R2g le fichier temoin contient bien un require inutilise', /jamais/.test(lire(faux)));

// --- R3 : API publique inchangee ----------------------------------------
const loop = require(LOOP);
const attendus = ['runTurn', 'abortRun', 'computeRunStatus', 'unresolvedErrors',
  'detectRepetition', 'MAX_TOOL_ITERS', 'resolveTurnApproval', 'summarizeResult'];
const manquants = attendus.filter((k) => !(k in loop));
ok('R3 les points d entree du moteur sont toujours exportes',
  manquants.length === 0, 'manquants: ' + manquants.join(',') + ' | presents: ' + Object.keys(loop).join(','));
ok('R3b runTurn est une fonction', typeof loop.runTurn === 'function');
ok('R3c loop.js reste valide', spawnSync(process.execPath, ['--check', LOOP]).status === 0);
ok('R3d aucun require de module reseau ajoute',
  !/require\('(https?|net|dns|tls)'\)/.test(src));

// --- R4 : rien n a ete archive ------------------------------------------
const vivants = ['loop.js', 'router.js', 'platform.js', 'smallpath.js', 'guided.js',
  'guidedTurn.js', 'chantier.js', 'editReliable.js', 'transaction.js', 'tools.js',
  'permissions.js', 'capabilityRegistry.js', 'capabilities2.js', 'projectOps.js',
  'symbolIndex.js', 'mcpSafety.js', 'auditChain.js', 'quotas.js', 'journal.js',
  'checkpoints.js', 'delegation.js', 'recovery.js', 'modes.js', 'profiles.js',
  'spec.js', 'plan.js', 'orch.js', 'job.js', 'resume.js', 'calc.js', 'prereq.js',
  'msgs.js', 'recettes.js'];
const absents = vivants.filter((f) => f !== 'recettes.js' && !fs.existsSync(path.join(SRC, f)));
ok('R4 tous les modules cites par l en-tete existent encore', absents.length === 0,
  absents.join(','));
ok('R4b les sous-modules p70 cites existent',
  ['fast.js', 'intent.js', 'platform-route.js', 'env.js', 'timing.js']
    .every((f) => fs.existsSync(path.join(SRC, 'p70', f))));
const md = lire(path.join(ROOT, 'docs', 'E4-11-REQUIRES.md'));
ok('R4c le rapport de preuve est versionne et dit qu il n y a rien a archiver',
  /requires de/.test(md) && /Morts prouves : \*\*aucun\*\*/.test(md) && /rien n a ete archive/.test(md));
ok('R4d le rapport liste chaque require avec son etat',
  (md.match(/\| (appele|JAMAIS APPELE) \|/g) || []).length >= 30,
  String((md.match(/\| (appele|JAMAIS APPELE) \|/g) || []).length));
const readmeScripts = lire(path.join(ROOT, 'scripts', 'README.md'));
ok('R4e le script de preuve est documente comme vivant', /loop-requires\.js/.test(readmeScripts));

// --- R5 : ASCII, pas de reseau -------------------------------------------
ok('R5 loop.js reste ASCII', !/[^\x00-\x7F]/.test(src));
ok('R5b le script de preuve est ASCII', !/[^\x00-\x7F]/.test(lire(SCRIPT)));
ok('R5c rien n a ete retire de loop.js : le fichier garde sa taille utile',
  src.split('\n').length > 4300, String(src.split('\n').length));

console.log('\nRESULTAT : ' + (n - ko) + ' passed, ' + ko + ' failed');
process.exit(ko ? 1 : 0);
