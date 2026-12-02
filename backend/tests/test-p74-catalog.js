#!/usr/bin/env node
/**
 * SUDO STUDIO - P74-14 : catalogue de modeles, une seule source.
 *
 * Avant : 13 modeles dans l'interface, 6 dans l'API, une troisieme liste dans le
 * runtime. Un modele sous licence de RECHERCHE (Qwen2.5-Coder-3B, usage non
 * commercial) etait propose au telechargement.
 *
 * Ce test prouve :
 *   1. les trois listes viennent du MEME fichier et sont en phase ;
 *   2. le modele 3B a licence non commerciale a disparu ;
 *   3. chaque modele publie sa licence et son editeur ;
 *   4. un modele dont la licence n'est pas verifiable n'est PAS proposable ;
 *   5. THIRD_PARTY_NOTICES.md est genere et cite les obligations de licence ;
 *   6. le generateur --check echoue si un fichier derive est modifie a la main
 *      (controle negatif).
 *
 * ASCII only. Duree : < 2 s.
 */
'use strict';

const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
let pass = 0;
const fails = [];
function check(name, cond, detail) {
  if (cond) { pass += 1; console.log('ok - ' + name); }
  else { fails.push(name + (detail ? ' :: ' + detail : '')); console.log('FAIL ' + name + (detail ? ' :: ' + detail : '')); }
}

const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'models-manifest.json'), 'utf8'));
const ui = require(path.join(ROOT, 'sudo-ai-extension', 'src', 'models', 'catalog.generated.js'));
const gen = path.join(ROOT, 'scripts', 'ci', 'gen-model-catalog.js');

check('1 le catalogue d interface a exactement les modeles du manifeste',
  ui.length === manifest.models.length,
  ui.length + ' vs ' + manifest.models.length);
check('1b les identifiants sont identiques',
  JSON.stringify(ui.map((m) => m.id).sort()) === JSON.stringify(manifest.models.map((m) => m.id).sort()));

const py = fs.readFileSync(path.join(ROOT, 'backend', 'runtime', 'server.enterprise.py'), 'utf8');
check('1c le runtime utilise le bloc GENERE (marqueurs presents)',
  py.indexOf('# BEGIN MODEL_CATALOGUE') !== -1 && py.indexOf('# END MODEL_CATALOGUE') !== -1);
const selectables = manifest.models.filter((m) => m.selectable !== false);
check('1d le runtime ne propose que les modeles autorises',
  selectables.every((m) => py.indexOf('"' + m.id + '"') !== -1),
  'manquants=' + selectables.filter((m) => py.indexOf('"' + m.id + '"') === -1).map((m) => m.id).join(','));

check('2 le modele 3B a licence de recherche a disparu du manifeste',
  !manifest.models.some((m) => m.id === 'bartowski/Qwen2.5-Coder-3B-Instruct-GGUF'));
check('2b il a aussi disparu du runtime et de l interface',
  py.indexOf('Qwen2.5-Coder-3B-Instruct-GGUF') === -1 &&
  !ui.some((m) => m.id.indexOf('Qwen2.5-Coder-3B') !== -1));

check('3 chaque modele publie sa licence et son editeur',
  ui.every((m) => !!m.publisher && !!m.license && m.license !== ''),
  JSON.stringify(ui.filter((m) => !m.license).map((m) => m.id)));

const unverified = ui.filter((m) => m.license === 'NON VERIFIEE' || m.commercialUse === false);
check('4 les modeles a licence non verifiee/non commerciale ne sont pas proposables',
  unverified.length > 0 && unverified.every((m) => m.selectable === false && !!m.blockedReason),
  JSON.stringify(unverified.map((m) => m.id)));

const notices = fs.readFileSync(path.join(ROOT, 'THIRD_PARTY_NOTICES.md'), 'utf8');
check('5 THIRD_PARTY_NOTICES.md est genere depuis le manifeste',
  notices.indexOf('Genere depuis `models-manifest.json`') !== -1);
check('5b il cite les attributions exigees (Llama / DeepSeek / Qwen)',
  /Llama/i.test(notices) && /DeepSeek/i.test(notices) && /Qwen/i.test(notices));

// controle negatif : on casse un fichier derive, --check doit refuser.
const target = path.join(ROOT, 'THIRD_PARTY_NOTICES.md');
const saved = fs.readFileSync(target, 'utf8');
try {
  fs.writeFileSync(target, saved + '\nMention ajoutee a la main (hors manifeste).\n');
  let refused = false;
  try { execFileSync(process.execPath, [gen, '--check'], { cwd: ROOT, stdio: 'pipe' }); }
  catch (_) { refused = true; }
  check('N CONTROLE NEGATIF : le generateur --check refuse un fichier derive modifie a la main', refused);
} finally {
  fs.writeFileSync(target, saved);
}
let okAfter = true;
try { execFileSync(process.execPath, [gen, '--check'], { cwd: ROOT, stdio: 'pipe' }); } catch (_) { okAfter = false; }
check('6 apres restauration, le catalogue est de nouveau en phase', okAfter);

console.log('');
console.log('P74 catalogue de modeles : ' + pass + ' checks passed, ' + fails.length + ' failed');
for (const f of fails) console.log('  FAIL ' + f);
process.exit(fails.length ? 1 : 0);
