#!/usr/bin/env node
/**
 * E2-3 : controle du BANC REEL (le banc lui-meme, pas un modele).
 *
 * Ce que cette suite verifie, en quelques millisecondes, sans reseau :
 *   1. les fixtures des TROIS projets sont bien versionnees dans le depot
 *      (bench/fixtures/nextjs, flutter, python) et non plus cachees dans le JS ;
 *   2. le catalogue compte au moins 30 taches deterministes sur les 3 projets ;
 *   3. chaque tache porte une verification executable (aucune note du modele) ;
 *   4. les mesures de jetons se lisent dans le journal, et un journal muet
 *      donne null (jamais un zero deguise en mesure) ;
 *   5. le mode REEL ne compte une tache comme reussie que si le moteur dit
 *      TERMINE (la porte qui empeche un faux 100 %).
 *
 * ASCII only.
 */
'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
let pass = 0;
const fails = [];
function check(nom, ok, detail) {
  if (ok) { pass += 1; console.log('ok - ' + nom); return; }
  fails.push(nom + (detail ? ' :: ' + detail : ''));
  console.log('FAIL - ' + nom + (detail ? ' :: ' + detail : ''));
}

const bench = require(path.join(ROOT, 'scripts', 'ci', 'agent-bench.js'));
const FIXTURES = path.join(ROOT, 'bench', 'fixtures');

// 1. fixtures versionnees
for (const [cle, dir] of [['next', 'nextjs'], ['flutter', 'flutter'], ['python', 'python']]) {
  const d = path.join(FIXTURES, dir);
  const existe = fs.existsSync(d) && fs.readdirSync(d).length > 0;
  check('1. fixture ' + dir + ' presente dans le depot', existe, d);
  const charge = Object.keys(bench.PROJETS[cle] || {});
  check('1b le banc charge ' + charge.length + ' fichiers de ' + dir, charge.length >= 1);
}
check('1c les fixtures ne sont plus ecrites en dur dans le banc',
  fs.readFileSync(path.join(ROOT, 'scripts', 'ci', 'agent-bench.js'), 'utf8')
    .indexOf("const FIXTURES_DIR = path.join(__dirname, '..', '..', 'bench', 'fixtures')") !== -1);

// 2. catalogue
const taches = bench.tasks();
check('2. le catalogue compte au moins 30 taches', taches.length >= 30, String(taches.length));
const projets = Array.from(new Set(taches.map((t) => t.project))).sort();
check('2b les trois projets sont couverts', projets.join(',') === 'flutter,next,python', projets.join(','));
const cats = Array.from(new Set(taches.map((t) => t.cat)));
check('2c les categories attendues existent',
  ['structure', 'modification', 'tests', 'generation'].every((c) => cats.indexOf(c) !== -1), cats.join(','));
check('2d aucune tache sans verification executable',
  taches.every((t) => typeof t.verify === 'function'));

// 3. lecture du journal (mesures)
const muet = bench.mesuresJournal('');
check('3. un journal muet donne null, pas zero',
  muet.appels === 0 && muet.genTps === null && muet.promptTps === null, JSON.stringify(muet));
// Format REEL du journal (cle=valeur), pas du JSON :
//   2026-... [INFO ] [agent] [-] appel modele | n=1 jetonsPrompt=900 ...
const fauxJournal = [
  '2026-01-01T00:00:00.000+00:00 [INFO ] [agent] [-] appel modele | n=1 jetonsPrompt=900 jetonsGeneres=120 ms=600 jetonsParSeconde=200 msPrompt=300 jetonsParSecondePrompt=3000',
  '2026-01-01T00:00:01.000+00:00 [INFO ] [agent] [-] appel modele | n=2 jetonsPrompt=100 jetonsGeneres=80 ms=400 jetonsParSeconde=200 msPrompt=50 jetonsParSecondePrompt=2000',
].join('\n');
const mesure = bench.mesuresJournal(fauxJournal);
check('3b appels, jetons et vitesses sont lus dans le journal',
  mesure.appels === 2 && mesure.promptTokens === 1000 && mesure.genTokens === 200 &&
  mesure.promptTps === 2500 && mesure.genTps === 200,
  JSON.stringify(mesure));
const sansTimings = bench.mesuresJournal(
  '2026-01-01T00:00:00.000+00:00 [INFO ] [agent] [-] appel modele | n=1 jetonsPrompt=50 jetonsGeneres=10 ms=100 jetonsParSeconde=100');
check('3c sans timings du runtime, la lecture du prompt reste NULL (non annoncee)',
  sansTimings.promptTps === null && sansTimings.genTps === 100, JSON.stringify(sansTimings));

// 4. la porte de statut du mode reel
const src = fs.readFileSync(path.join(ROOT, 'scripts', 'ci', 'agent-bench.js'), 'utf8');
check('4. le mode reel exige le statut TERMINE du moteur',
  /!IS_REAL \|\| statut === 'TERMINE'/.test(src));
check('4b le banc lit le journal (readJournalDir defini)',
  /function readJournalDir/.test(src) && /readJournalDir\(w\.logsDir\)/.test(src));
check('4c la RAM du runtime vient du script PC (--ram), jamais inventee',
  /const RAM_ARG/.test(src) && /ramPicRuntimeMo: RAM_ARG/.test(src));
check('4d le rapport expose le profil et le modele', /profil: rows\.length/.test(src) && /parProfil/.test(src));

console.log('');
console.log('E2-3 : ' + pass + ' checks passed, ' + fails.length + ' failed');
if (fails.length) { for (const f of fails) console.log('  FAIL ' + f); process.exit(1); }
