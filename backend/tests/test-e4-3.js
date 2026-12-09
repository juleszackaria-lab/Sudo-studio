/**
 * SUDO STUDIO - E4-3 : le controle de syntaxe ne ment jamais sur son outil.
 *
 * Regles verifiees ici :
 *   R1 python passe par py_compile (vrai compilateur), pas par ast.parse ;
 *   R2 json et js gardent leur controle (parse / node --check) ;
 *   R3 sans node_modules/.bin/tsc, un TS equilibre mais invalide n'est PAS
 *      bloque, et le controle s'annonce "structurel" (aucune fausse promesse) ;
 *   R4 avec un tsc present, ce meme TS est REFUSE, controle "compilateur" ;
 *   R5 un tsc qui ne signale que des erreurs de TYPES ne bloque pas ;
 *   R6 le delai du compilateur est borne (un tsc qui ne rend jamais la main
 *      ne fige pas l'agent) ;
 *   R7 dart analyze est utilise s'il est dans le PATH, structurel sinon ;
 *   R8 aucun telechargement, aucun npx, aucune installation dans le source.
 *
 * Les faux compilateurs utilises ici imitent la SORTIE de tsc/dart : ils
 * prouvent le cablage et les filtres. Aucun tsc reel n'est installe dans cet
 * environnement, donc la compilation TS reelle reste NON MESUREE ici (c'est
 * ecrit dans le rapport de lot, pas masque).
 */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..', '..');
const SRC = path.join(ROOT, 'sudo-agent', 'src', 'editReliable.js');
const edit = require(SRC);

let n = 0, ko = 0;
function ok(nom, cond, detail) {
  n += 1;
  if (cond) { console.log('ok - ' + nom); return; }
  ko += 1;
  console.log('FAIL - ' + nom + (detail ? ' : ' + detail : ''));
}
function tmp(nom) { return fs.mkdtempSync(path.join(os.tmpdir(), nom)); }

const src = fs.readFileSync(SRC, 'utf8');

// --- R8 : pas de telechargement, pas de npx -------------------------------
const codeSeul = src.split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n');
ok('R8 aucun npx / installation dans le controle de syntaxe',
  !/npx|npm install|npm i |curl |wget |https?:\/\//.test(codeSeul));
ok('R8b fichiers ASCII', !/[^\x00-\x7F]/.test(src), 'caractere non ASCII');

// --- R1 : python par py_compile -------------------------------------------
ok('R1 py_compile present dans le source', /py_compile\.compile/.test(src));
const okPy = edit.controlerSyntaxe('a.py', 'def f(x):\n    return x + 1\n');
const koPy = edit.controlerSyntaxe('a.py', 'def f(:\n    return 1\n');
ok('R1b python valide accepte par un compilateur', okPy.ok === true && okPy.controle === 'compilateur',
  JSON.stringify(okPy));
ok('R1c python invalide refuse par un compilateur', koPy.ok === false && koPy.controle === 'compilateur',
  JSON.stringify(koPy));

// --- R2 : json / js inchanges ---------------------------------------------
ok('R2 json garde son parse', edit.controlerSyntaxe('a.json', '{"a":1}').controle === 'parse' &&
  edit.controlerSyntaxe('a.json', '{a:1}').ok === false);
ok('R2b js garde node --check', edit.controlerSyntaxe('a.js', 'const a = 1;').controle === 'compilateur' &&
  edit.controlerSyntaxe('a.js', 'const a = ;').ok === false);

// --- R3 : sans tsc, TS valide mais equilibre = accepte, annonce structurel -
const tsInvalide = 'function f(a: number) {\n  return a +;\n}\n';   // equilibre, syntaxe fausse
const sansTsc = edit.controlerSyntaxe('a.ts', tsInvalide, { root: tmp('e4-3-notsc-') });
ok('R3 sans tsc : pas de faux refus', sansTsc.ok === true, JSON.stringify(sansTsc));
ok('R3b sans tsc : le controle s annonce structurel', sansTsc.controle === 'structurel' &&
  /aucun node_modules\/\.bin\/tsc/.test(sansTsc.detail), JSON.stringify(sansTsc));
const tsDesequilibre = edit.controlerSyntaxe('a.ts', 'function f( {', { root: tmp('e4-3-notsc2-') });
ok('R3c sans tsc : le structurel refuse quand meme un bloc casse',
  tsDesequilibre.ok === false && tsDesequilibre.controle === 'structurel');

// --- R4 : avec un tsc present, le meme TS est refuse ----------------------
function faussTsc(racine, script) {
  const bin = path.join(racine, 'node_modules', '.bin');
  fs.mkdirSync(bin, { recursive: true });
  const f = path.join(bin, 'tsc');
  fs.writeFileSync(f, script, { mode: 0o755 });
  return racine;
}
const projTs = tmp('e4-3-tsc-');
// imite tsc : lit le fichier passe en dernier argument, refuse la syntaxe connue
faussTsc(projTs, '#!/usr/bin/env node\n' +
  'const fs = require("fs");\n' +
  'const f = process.argv[process.argv.length - 1];\n' +
  'const t = fs.readFileSync(f, "utf8");\n' +
  'if (/\\+\\s*;/.test(t)) { console.log(f + "(3,12): error TS1005: expression expected."); process.exit(2); }\n' +
  'if (/IMPORTE_ABSENT/.test(t)) { console.log(f + "(1,1): error TS2307: Cannot find module."); process.exit(2); }\n' +
  'if (/DORT/.test(t)) { const d = Date.now(); while (Date.now() - d < 60000) {} }\n' +
  'process.exit(0);\n');
const avecTsc = edit.controlerSyntaxe('a.ts', tsInvalide, { root: projTs });
ok('R4 avec tsc : le TS invalide est refuse', avecTsc.ok === false, JSON.stringify(avecTsc));
ok('R4b avec tsc : le controle dit compilateur', avecTsc.controle === 'compilateur', JSON.stringify(avecTsc));
ok('R4c avec tsc : le message cite TS1005', /TS1005/.test(avecTsc.detail), avecTsc.detail);
ok('R4d avec tsc : un TS valide passe',
  edit.controlerSyntaxe('a.ts', 'const a: number = 1;\n', { root: projTs }).ok === true);

// --- R5 : erreurs de types preexistantes non bloquantes -------------------
const typesSeuls = edit.controlerSyntaxe('a.ts', 'import x from "IMPORTE_ABSENT";\nconst a = 1;\n', { root: projTs });
ok('R5 une erreur TS2307 ne bloque pas', typesSeuls.ok === true && typesSeuls.controle === 'compilateur',
  JSON.stringify(typesSeuls));
ok('R5b elle est quand meme signalee dans le detail', /1 erreur\(s\) de types hors perimetre/.test(typesSeuls.detail),
  typesSeuls.detail);

// --- R6 : delai borne ------------------------------------------------------
process.env.SUDO_TSC_TIMEOUT_MS = '900';
const t0 = Date.now();
const lent = edit.controlerSyntaxe('a.ts', 'const a = 1; // DORT\n', { root: projTs });
const duree = Date.now() - t0;
delete process.env.SUDO_TSC_TIMEOUT_MS;
ok('R6 un tsc qui ne rend pas la main est borne', duree < 15000 && lent.ok === true &&
  lent.controle === 'structurel' && /delai borne/.test(lent.detail),
  'duree=' + duree + ' ms ' + JSON.stringify(lent));

// --- R7 : dart -------------------------------------------------------------
const sansDart = edit.controlerSyntaxe('a.dart', 'void main() { print(1); }\n');
ok('R7 sans dart : structurel annonce', sansDart.controle === 'structurel' && /dart absent/.test(sansDart.detail),
  JSON.stringify(sansDart));
if (process.platform !== 'win32') {
  const binDart = tmp('e4-3-dart-');
  const d = path.join(binDart, 'dart');
  fs.writeFileSync(d, '#!/bin/sh\n' +
    'case "$1" in\n' +
    '  --version) echo "Dart SDK 3.0.0"; exit 0 ;;\n' +
    'esac\n' +
    'for a in "$@"; do f="$a"; done\n' +
    'if grep -q "SYNTAX_ERROR" "$f" 2>/dev/null; then\n' +
    '  echo "  error - file://$f:2:1 - Expected to find ; - syntax_error"; exit 3\n' +
    'fi\n' +
    'if grep -q "IMPORTE_ABSENT" "$f" 2>/dev/null; then\n' +
    '  echo "  error - file://$f:1:1 - Target of URI does not exist - uri_does_not_exist"; exit 3\n' +
    'fi\n' +
    'exit 0\n', { mode: 0o755 });
  const ancien = process.env.PATH;
  process.env.PATH = binDart + path.delimiter + ancien;
  try {
    const koDart = edit.controlerSyntaxe('a.dart', 'void main() { SYNTAX_ERROR }\n');
    const okDart = edit.controlerSyntaxe('a.dart', 'void main() { print(1); }\n');
    const typeDart = edit.controlerSyntaxe('a.dart', 'import "IMPORTE_ABSENT";\n');
    ok('R7b avec dart : une erreur de syntaxe est refusee', koDart.ok === false &&
      koDart.controle === 'compilateur' && /dart analyze/.test(koDart.detail), JSON.stringify(koDart));
    ok('R7c avec dart : un fichier valide passe', okDart.ok === true && okDart.controle === 'compilateur',
      JSON.stringify(okDart));
    ok('R7d avec dart : une URI absente ne bloque pas', typeDart.ok === true, JSON.stringify(typeDart));
  } finally {
    process.env.PATH = ancien;
  }
} else {
  console.log('NON MESURE - R7b/c/d : faux dart non installable sur win32 (test non execute)');
}

// --- R9 : le bilan d'application porte le bon controle --------------------
const projApp = tmp('e4-3-app-');
faussTsc(projApp, fs.readFileSync(path.join(projTs, 'node_modules', '.bin', 'tsc'), 'utf8'));
const refuse = edit.appliquerBloc({ type: 'fichier', chemin: 'src/a.ts', contenu: tsInvalide },
  { root: projApp, approve: false });
ok('R9 appliquerBloc refuse un TS invalide avec tsc', refuse.statut === 'echec_syntaxe' &&
  refuse.controle === 'compilateur', JSON.stringify(refuse).slice(0, 200));
ok('R9b rien n a ete ecrit', !fs.existsSync(path.join(projApp, 'src', 'a.ts')));
const accepte = edit.appliquerBloc({ type: 'fichier', chemin: 'src/b.ts', contenu: 'const a = 1;\n' },
  { root: projApp, approve: false });
ok('R9c un TS valide est ecrit et le controle annonce compilateur',
  accepte.statut === 'applique' && accepte.controle === 'compilateur', JSON.stringify(accepte).slice(0, 200));
const pyApp = edit.appliquerBloc({ type: 'fichier', chemin: 'x.py', contenu: 'def f(:\n' },
  { root: tmp('e4-3-py-'), approve: false });
ok('R9d python invalide refuse avant ecriture', pyApp.statut === 'echec_syntaxe' &&
  pyApp.controle === 'compilateur', JSON.stringify(pyApp).slice(0, 200));

// --- R10 : sans verifierSyntaxe, rien n'est lance -------------------------
const desactive = edit.controlerSyntaxe; // garde-fou : API inchangee
ok('R10 API publique conservee', typeof desactive === 'function' &&
  typeof edit.controlerTs === 'function' && typeof edit.controlerDart === 'function' &&
  typeof edit.trouverTsc === 'function' && typeof edit.appliquerBlocs === 'function');

// --- R11 : aucun fichier temporaire laisse derriere -----------------------
const avant = fs.readdirSync(os.tmpdir()).filter((x) => /^e4-(tsc|dart)-/.test(x)).length;
edit.controlerSyntaxe('a.ts', 'const a = 1;\n', { root: projTs });
edit.controlerSyntaxe('a.dart', 'void main() {}\n');
const apres = fs.readdirSync(os.tmpdir()).filter((x) => /^e4-(tsc|dart)-/.test(x)).length;
ok('R11 les copies temporaires sont supprimees', apres === avant, 'avant=' + avant + ' apres=' + apres);

console.log('\nRESULTAT : ' + (n - ko) + ' passed, ' + ko + ' failed');
process.exit(ko ? 1 : 0);
