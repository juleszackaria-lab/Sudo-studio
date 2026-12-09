#!/usr/bin/env node
/**
 * SUDO STUDIO - E4-11 : quels `require` de loop.js sont APPELES, lesquels sont
 * morts (avec preuve).
 *
 * Methode (statique, reproductible, aucune execution du moteur) :
 *   - on ne retient que les requires de TETE (ligne commencant par `const X =
 *     require(` sans indentation) : les `require` inline dans une fonction sont
 *     comptes a part, ils ne disent rien de la sante du module ;
 *   - pour chaque require, on compte les REFERENCES dans le corps du fichier
 *     (`X(`, `X.`, `X[`, `{ X }` deja vu a la declaration) ;
 *   - 0 reference = mort PROUVE -> sortie 1 (une regression future echoue).
 *
 * Le rapport est aussi ecrit en Markdown (`--sortie <fichier>`), pour etre cite
 * dans un rapport de session sans recopier a la main.
 *
 * Usage :
 *   node scripts/ci/loop-requires.js
 *   node scripts/ci/loop-requires.js --json
 *   node scripts/ci/loop-requires.js --sortie docs/E4-11-REQUIRES.md
 *
 * Stdlib seule, ASCII only, aucun reseau.
 */
'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..', '..');
const CIBLE = path.join(ROOT, 'sudo-agent', 'src', 'loop.js');

function analyser(fichier) {
  const src = fs.readFileSync(fichier, 'utf8');
  const lignes = src.split('\n');
  const tetes = [];
  const inline = [];
  lignes.forEach((l, i) => {
    const tete = /^const\s+([A-Za-z_$][\w$]*)\s*=\s*require\((['"])([^'"]+)\2\)/.exec(l);
    if (tete) {
      tetes.push({ ligne: i + 1, nom: tete[1], cible: tete[3] });
      return;
    }
    const detruit = /^const\s*\{([^}]*)\}\s*=\s*require\((['"])([^'"]+)\2\)/.exec(l);
    if (detruit) {
      const noms = detruit[1].split(',').map((x) => x.trim()).filter(Boolean);
      for (const nom of noms) tetes.push({ ligne: i + 1, nom: nom, cible: detruit[3], destructure: true });
      return;
    }
    const dedans = /\brequire\((['"])([^'"]+)\1\)/.exec(l);
    if (dedans) inline.push({ ligne: i + 1, cible: dedans[2] });
  });
  // Corps = tout sauf les lignes de require de tete.
  const lignesTete = new Set(tetes.map((t) => t.ligne));
  const corps = lignes.filter((l, i) => !lignesTete.has(i + 1)).join('\n');
  for (const t of tetes) {
    const nom = t.nom.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp('\\b' + nom + '\\s*[.(\\[]', 'g');
    t.references = (corps.match(re) || []).length;
    t.etat = t.references > 0 ? 'appele' : 'JAMAIS APPELE';
  }
  return { fichier: fichier, lignes: lignes.length, tetes: tetes, inline: inline };
}

const r = analyser(CIBLE);
const morts = r.tetes.filter((t) => t.references === 0);

const iSortie = process.argv.indexOf('--sortie');
if (process.argv.indexOf('--json') !== -1) {
  process.stdout.write(JSON.stringify({ fichier: path.relative(ROOT, r.fichier),
    lignes: r.lignes, requiresTete: r.tetes, requiresInline: r.inline,
    morts: morts.map((m) => m.nom) }, null, 2) + '\n');
  process.exit(morts.length ? 1 : 0);
}

console.log('=== ' + path.relative(ROOT, r.fichier) + ' : ' + r.tetes.length
  + ' requires de tete, ' + r.inline.length + ' require(s) inline');
for (const t of r.tetes) {
  console.log(String(t.references).padStart(3) + ' ref  ligne ' + String(t.ligne).padStart(4)
    + '  ' + t.nom.padEnd(14) + ' <- ' + t.cible + '   [' + t.etat + ']');
}
console.log('morts prouves : ' + (morts.length ? morts.map((m) => m.nom).join(', ') : 'aucun'));

if (iSortie !== -1 && process.argv[iSortie + 1]) {
  const md = [];
  md.push('# E4-11 - requires de `sudo-agent/src/loop.js` (genere)');
  md.push('');
  md.push('Genere par `node scripts/ci/loop-requires.js --sortie docs/E4-11-REQUIRES.md`.');
  md.push('`ref` = nombre de references dans le corps du fichier ; `0` = mort prouve.');
  md.push('');
  md.push('| ligne | require | ref | etat |');
  md.push('|---|---|---|---|');
  for (const t of r.tetes) md.push('| ' + t.ligne + ' | `' + t.nom + '` <- `' + t.cible + '` | ' + t.references + ' | ' + t.etat + ' |');
  md.push('');
  md.push('Requires inline (dans une fonction, non juges ici) : ' + r.inline.length
    + (r.inline.length ? ' (' + r.inline.map((i) => 'ligne ' + i.ligne + ' `' + i.cible + '`').join(', ') + ')' : ''));
  md.push('');
  md.push('Morts prouves : **' + (morts.length ? morts.map((m) => m.nom).join(', ') : 'aucun') + '**.');
  md.push('Consequence : rien n a ete archive (on n archive que ce qui est prouve mort).');
  fs.writeFileSync(process.argv[iSortie + 1], md.join('\n') + '\n', 'utf8');
  console.log('rapport ecrit : ' + process.argv[iSortie + 1]);
}
process.exit(0);
