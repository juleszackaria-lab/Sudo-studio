// E4-1 - README VERIDIQUE.
//
// Le README annoncait 25 suites alors que le compositeur en execute 102. Ce
// test relie le README au compositeur : il echoue des que le nombre annonce
// diverge de `listeSuites()` (donc de ce que `npm test` execute vraiment), et
// il verifie que chaque affirmation de la section d'etat cite un moyen de
// verification qui existe (fichier ou commande).
// ASCII only, aucun reseau, moins d'une seconde.
'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..', '..');
const README = path.join(ROOT, 'README.md');
const runAll = require(path.join(__dirname, 'run-all.js'));

let pass = 0;
const fails = [];
function check(nom, fn) {
  try {
    const r = fn();
    if (r === false) throw new Error('assertion fausse');
    console.log('ok - ' + nom);
    pass += 1;
  } catch (e) {
    console.log('FAIL - ' + nom + ' : ' + ((e && e.message) || e));
    fails.push(nom);
  }
}
function eq(a, b, msg) {
  if (JSON.stringify(a) !== JSON.stringify(b)) {
    throw new Error((msg || 'egalite') + ' : attendu ' + JSON.stringify(b) + ', recu ' + JSON.stringify(a));
  }
}

const texte = fs.readFileSync(README, 'utf8');
const reelles = runAll.listeSuites({ verbose: false }).length;

console.log('E4-1 README veridique : ' + reelles + ' suites executees par le compositeur');

check('R1 le compositeur expose la liste reelle (pas une liste recopiee)', () => {
  eq(typeof runAll.listeSuites, 'function', 'listeSuites exportee');
  eq(reelles > 90, true, 'nombre plausible : ' + reelles);
  return true;
});

check('R2 chaque nombre de suites annonce dans le README est le nombre reel', () => {
  const annonces = [];
  const re = /(\d{1,4})\s+suites/g;
  let m;
  while ((m = re.exec(texte)) !== null) annonces.push(Number(m[1]));
  eq(annonces.length > 0, true, 'le README annonce au moins un nombre');
  const faux = annonces.filter((n) => n !== reelles);
  eq(faux, [], 'nombres annonces differents du reel (' + reelles + ')');
  return true;
});

check('R3 aucune valeur perimee connue ne subsiste', () => {
  eq(/\b25\s+suites/.test(texte), false, 'ancien chiffre 25 absent');
  return true;
});

check('R4 la section d etat cite le moyen de verification du nombre', () => {
  eq(texte.indexOf('backend/tests/test-e4-1.js') !== -1, true, 'le test lui-meme est cite');
  eq(texte.indexOf('npm test') !== -1, true, 'la commande est citee');
  return true;
});

check('R5 chaque fichier cite par la section d etat existe vraiment', () => {
  const section = texte.slice(texte.indexOf('État du dépôt'), texte.indexOf('## Contenu réel'));
  eq(section.length > 500, true, 'section d etat presente (' + section.length + ' caracteres)');
  const chemins = Array.from(section.matchAll(/`([A-Za-z0-9_./-]+\.(?:js|ps1|md))`/g)).map((m) => m[1]);
  eq(chemins.length >= 6, true, 'chemins cites : ' + chemins.length);
  // un fichier cite peut vivre a la racine, dans backend/tests/ (suites) ou
  // dans sudo-agent/src/ (modules du moteur cites par leur nom de fichier).
  const manquants = chemins.filter((p) => !fs.existsSync(path.join(ROOT, p))
    && !fs.existsSync(path.join(ROOT, 'backend', 'tests', p))
    && !fs.existsSync(path.join(ROOT, 'sudo-agent', 'src', p)));
  eq(manquants, [], 'fichiers cites mais absents du depot');
  return true;
});

check('R6 les rapports de lots cites existent', () => {
  for (const d of ['docs/H1-RAPPORT.md', 'docs/E1-1-RAPPORT.md', 'docs/E2-1-RAPPORT.md',
    'docs/E3-1-RAPPORT.md', 'docs/D1-RAPPORT.md']) {
    eq(fs.existsSync(path.join(ROOT, d)), true, d + ' existe');
  }
  return true;
});

check('R7 les recettes citees existent (et ne sont pas annoncees comme executees)', () => {
  for (const s of ['scripts/agent-final.ps1', 'scripts/bench-agent.ps1', 'scripts/devops-recette.ps1']) {
    eq(fs.existsSync(path.join(ROOT, s)), true, s + ' existe');
  }
  eq(/non rejouée sur ce poste|non exécutée ici|NON MESURÉ ici/.test(texte), true,
    'le README dit ce qui n a pas ete execute');
  return true;
});

console.log('');
console.log('RESULTAT : ' + pass + ' passed, ' + fails.length + ' failed');
if (fails.length) {
  for (const f of fails) console.log('  FAIL ' + f);
  process.exit(1);
}
