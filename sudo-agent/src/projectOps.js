'use strict';
/**
 * E4-6 : CAPACITES DETERMINISTES DU PROJET.
 *
 * "Le moteur fait, le modele redige." Ce module ne redige rien et ne devine
 * rien : il DECIDE et il VERIFIE.
 *   - quel est la commande de tests du projet (et son origine : manifeste lu) ;
 *   - quel test a echoue la derniere fois (registre sur disque), et comment le
 *     relancer seul quand c'est possible ;
 *   - quel formateur est REELLEMENT installe dans le projet (jamais de
 *     telechargement) ;
 *   - quelles commandes git executent statut / diff / branche / commit ;
 *   - ce qu'un chercher-remplacer changerait (apercu complet AVANT d'ecrire) ;
 *   - comment ajouter/retirer une dependance dans le MANIFESTE, sans reseau.
 *
 * Execution : les commandes sont lancees par l'outil `bash` normal (donc
 * approbation, journal, verdict, quotas E4-5, sandbox L1). Les ecritures de
 * fichiers passent par la transaction E4-4 (tout-ou-rien verifie par hash).
 *
 * Stdlib pure (fs, path), aucun reseau, ASCII only.
 */

const fs = require('fs');
const path = require('path');
const transaction = require('./transaction');
const quotas = require('./quotas'); // E4-5 : les octets ecrits comptent pour la session

const MAX_FICHIERS = 4000;       // parcours borne
const MAX_TAILLE = 512 * 1024;   // un fichier plus gros n'est pas remplace
const DIRS_SAUTES = ['.git', 'node_modules', 'build', 'dist', 'out', 'target',
  '.venv', 'venv', '__pycache__', '.dart_tool', '.next', 'coverage', '.gradle'];

// ------------------------------------------------------------------ outils

function lireJson(p) {
  try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch (_) { return null; }
}

function existe(p) { try { return fs.statSync(p).isFile(); } catch (_) { return false; } }
function dossier(p) { try { return fs.statSync(p).isDirectory(); } catch (_) { return false; } }

/** Parcours borne du projet (fichiers seulement, dossiers techniques sautes). */
function fichiers(root, opt) {
  const o = opt || {};
  const out = [];
  const maxN = o.max || MAX_FICHIERS;
  const extensions = o.extensions || null;
  const pile = [''];
  while (pile.length && out.length < maxN) {
    const rel = pile.shift();
    let entrees = [];
    try { entrees = fs.readdirSync(path.join(root, rel), { withFileTypes: true }); } catch (_) { continue; }
    for (const e of entrees) {
      const r = rel ? rel + '/' + e.name : e.name;
      if (e.isDirectory()) {
        if (DIRS_SAUTES.indexOf(e.name) !== -1) continue;
        if (e.name.charAt(0) === '.' && e.name !== '.github') continue;
        pile.push(r);
        continue;
      }
      if (!e.isFile()) continue;
      if (extensions) {
        const ext = path.extname(e.name).slice(1).toLowerCase();
        if (extensions.indexOf(ext) === -1) continue;
      }
      out.push(r);
      if (out.length >= maxN) break;
    }
  }
  return out.sort();
}

// ------------------------------------------------------------ tests

/**
 * Commande de tests REELLE du projet, lue dans un manifeste.
 * -> { ok, commande, origine } | { ok: false, raison }
 * Aucune commande n'est inventee : sans manifeste reconnaissable, on le dit.
 */
function detecterTests(root) {
  const pkg = lireJson(path.join(root, 'package.json'));
  if (pkg && pkg.scripts && typeof pkg.scripts.test === 'string' && pkg.scripts.test.trim()) {
    const t = pkg.scripts.test.trim();
    // `npm test` sans script de test reel est le placeholder qui echoue toujours.
    if (!/no test specified/i.test(t)) {
      return { ok: true, commande: 'npm test --silent', origine: 'package.json > scripts.test' };
    }
  }
  if (existe(path.join(root, 'pubspec.yaml'))) {
    return { ok: true, commande: 'flutter test', origine: 'pubspec.yaml (projet Flutter)' };
  }
  if (existe(path.join(root, 'pytest.ini')) || existe(path.join(root, 'conftest.py')) ||
      existe(path.join(root, 'pyproject.toml'))) {
    return { ok: true, commande: 'python3 -m pytest -q', origine: 'projet Python (pytest)' };
  }
  if (existe(path.join(root, 'build.gradle')) || existe(path.join(root, 'build.gradle.kts'))) {
    return dossier(path.join(root, 'src')) && existe(path.join(root, 'gradlew'))
      ? { ok: true, commande: './gradlew test', origine: 'build.gradle + gradlew' }
      : { ok: false, raison: 'projet Gradle sans gradlew : commande de tests non determinable' };
  }
  if (existe(path.join(root, 'Cargo.toml'))) return { ok: true, commande: 'cargo test', origine: 'Cargo.toml' };
  if (existe(path.join(root, 'go.mod'))) return { ok: true, commande: 'go test ./...', origine: 'go.mod' };
  if (existe(path.join(root, 'Makefile'))) {
    let mk = '';
    try { mk = fs.readFileSync(path.join(root, 'Makefile'), 'utf8'); } catch (_) {}
    if (/^test\s*:/m.test(mk)) return { ok: true, commande: 'make test', origine: 'Makefile > cible test' };
  }
  return { ok: false, raison: 'aucun manifeste de tests reconnaissable (package.json, pubspec.yaml, ' +
    'pytest, gradle, cargo, go, Makefile)' };
}

/** Lit le nombre de tests passes/echoues dans une sortie de tests. */
function analyserSortieTests(texte) {
  const t = String(texte || '');
  const out = { passes: null, echoues: null, cibles: [] };
  const m = /(\d+)\s+passed/i.exec(t) || /(\d+)\s+passing/i.exec(t) || /(\d+)\s+OK\b/.exec(t);
  if (m) out.passes = parseInt(m[1], 10);
  const f = /(\d+)\s+failed/i.exec(t) || /(\d+)\s+failing/i.exec(t);
  if (f) out.echoues = parseInt(f[1], 10);
  // pytest : "FAILED tests/test_x.py::test_y - ..."
  const py = t.match(/^FAILED\s+([^\s]+)/gm) || [];
  for (const l of py.slice(0, 50)) out.cibles.push(l.replace(/^FAILED\s+/, '').trim());
  // jest/mocha : "FAIL fichier.spec.js" ou "x fichier.spec.js"
  const jsFile = t.match(/^\s*(?:FAIL|[xX])\s+([^\s]+\.(?:js|ts|jsx|tsx|mjs|cjs))/gm) || [];
  for (const l of jsFile.slice(0, 50)) {
    const c = l.replace(/^\s*(?:FAIL|[xX])\s+/, '').trim();
    if (out.cibles.indexOf(c) === -1) out.cibles.push(c);
  }
  // flutter : "00:01 +0 -1: Some tests failed."
  const fl = /-\s*(\d+):\s*Some tests failed/i.exec(t);
  if (fl && out.echoues === null) out.echoues = parseInt(fl[1], 10);
  return out;
}

/** Registre du dernier echec (pour "relance le dernier test echoue"). */
function cheminDernierEchec(root) {
  return path.join(root, '.sudo-agent', 'dernier-echec.json');
}

function enregistrerDernierEchec(root, info) {
  try {
    const p = cheminDernierEchec(root);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    const txt = JSON.stringify(Object.assign({ at: new Date().toISOString() }, info), null, 1);
    fs.writeFileSync(p + '.tmp', txt, 'utf8');
    fs.renameSync(p + '.tmp', p);
    return { ok: true, chemin: '.sudo-agent/dernier-echec.json' };
  } catch (e) { return { ok: false, raison: String((e && e.message) || e).slice(0, 120) }; }
}

function lireDernierEchec(root) {
  const j = lireJson(cheminDernierEchec(root));
  return j && typeof j === 'object' ? j : null;
}

/**
 * Commande qui ne relance QUE le dernier echec, si c'est determinable.
 * -> { ok, commande, cibles } | { ok:false, raison }
 */
function commandeRelanceEchec(root) {
  const d = lireDernierEchec(root);
  if (!d) return { ok: false, raison: 'aucun echec de test enregistre dans ce projet' };
  const cibles = Array.isArray(d.cibles) ? d.cibles.filter(Boolean).slice(0, 20) : [];
  if (!cibles.length) {
    return { ok: false, raison: 'le dernier echec ne nomme aucune cible (impossible de relancer ' +
      'un seul test sans deviner)', dernier: d };
  }
  if (/pytest/.test(String(d.commande || ''))) {
    return { ok: true, commande: 'python3 -m pytest -q ' + cibles.join(' '), cibles: cibles,
      origine: 'cibles FAILED du dernier passage pytest' };
  }
  if (/npm test|jest|mocha|vitest/.test(String(d.commande || ''))) {
    const fichiers = cibles.filter((c) => /\.(js|ts|jsx|tsx|mjs|cjs)$/.test(c));
    if (!fichiers.length) return { ok: false, raison: 'echec javascript sans fichier identifiable dans la sortie' };
    // Aucun lanceur telecharge : on n'utilise que le binaire DEJA installe dans le
    // projet. S'il est absent, la relance ciblee n'est pas determinable.
    const bin = ['jest', 'vitest', 'mocha'].map((nom) => ({ nom, p: path.join(root, 'node_modules', '.bin', nom) }))
      .filter((x) => existe(x.p))[0];
    if (!bin) {
      return { ok: false, raison: 'aucun lanceur installe dans node_modules/.bin (jest, vitest, mocha) : ' +
        'relance ciblee impossible sans installer quoi que ce soit' };
    }
    return { ok: true, commande: '"' + bin.p + '" ' + fichiers.join(' '), cibles: fichiers,
      origine: 'fichiers en echec du dernier passage (' + bin.nom + ' du projet)' };
  }
  if (/flutter/.test(String(d.commande || ''))) {
    const fichiers = cibles.filter((c) => /\.dart$/.test(c));
    if (fichiers.length) return { ok: true, commande: 'flutter test ' + fichiers.join(' '), cibles: fichiers,
      origine: 'fichiers en echec du dernier passage flutter' };
  }
  return { ok: false, raison: 'la relance ciblee n est pas determinable pour ce projet (commande : ' +
    String(d.commande || '?').slice(0, 60) + ')' };
}

// ------------------------------------------------------------ formateur

/**
 * Formateur REELLEMENT present (outil du projet ou du PATH). Jamais installe.
 * -> { ok, commande, outil, source } | { ok:false, raison }
 */
function detecterFormateur(root, opts) {
  const o = opts || {};
  const binProjet = (nom) => {
    const p = path.join(root, 'node_modules', '.bin', nom);
    try { if (fs.statSync(p).isFile()) return p; } catch (_) {}
    return null;
  };
  const prettier = binProjet('prettier');
  if (prettier) {
    const cible = o.verifier ? ' --check .' : ' --write .';
    return { ok: true, outil: 'prettier', source: 'node_modules/.bin/prettier',
      commande: '"' + prettier + '"' + cible };
  }
  if (existe(path.join(root, 'pubspec.yaml'))) {
    return { ok: true, outil: 'dart format', source: 'projet Flutter/Dart (dart du SDK)',
      commande: o.verifier ? 'dart format --output=none --set-exit-if-changed .' : 'dart format .' };
  }
  if (existe(path.join(root, 'pyproject.toml')) || existe(path.join(root, 'setup.cfg'))) {
    return { ok: true, outil: 'black', source: 'projet Python',
      commande: o.verifier ? 'python3 -m black --check .' : 'python3 -m black .' };
  }
  if (existe(path.join(root, 'go.mod'))) {
    return { ok: true, outil: 'gofmt', source: 'go.mod', commande: 'gofmt -w .' };
  }
  return { ok: false, raison: 'aucun formateur du projet detecte (prettier dans ' +
    'node_modules/.bin, dart format, black, gofmt) : rien ne sera installe' };
}

// ------------------------------------------------------------ git

const GIT_SOUS = ['status', 'diff', 'branch', 'commit', 'log'];

/** Commande git deterministe pour un sous-verbe. Lecture libre, commit = ecriture. */
function commandeGit(root, sous, opt) {
  const o = opt || {};
  const s = String(sous || '').toLowerCase();
  if (!dossier(path.join(root, '.git'))) {
    // worktree / sous-dossier : git le dira lui-meme, on ne devine pas le depot.
    return { ok: false, raison: 'ce dossier n est pas un depot git (pas de .git)' };
  }
  if (s === 'status') return { ok: true, lecture: true, commande: 'git status --porcelain=v1 -b' };
  if (s === 'diff') {
    const f = o.fichier ? String(o.fichier).replace(/"/g, '') : '';
    return { ok: true, lecture: true, commande: 'git diff --stat' + (f ? ' -- "' + f + '"' : '') };
  }
  if (s === 'branch') return { ok: true, lecture: true, commande: 'git branch --show-current' };
  if (s === 'log') return { ok: true, lecture: true, commande: 'git log --oneline -n 10' };
  if (s === 'commit') {
    const msg = String(o.message || '').trim();
    if (!msg) return { ok: false, ambigu: true, raison: 'message de commit manquant : je ne devine pas le message' };
    if (msg.length > 200) return { ok: false, raison: 'message de commit trop long (200 caracteres max)' };
    const safe = msg.replace(/["`$\\]/g, '').replace(/\s+/g, ' ');
    // `git add -u` : uniquement les fichiers DEJA suivis. Aucun ajout en masse.
    return { ok: true, lecture: false, commande: 'git add -u && git commit -m "' + safe + '"', message: safe };
  }
  return { ok: false, raison: 'sous-commande git non prise en charge : ' + sous };
}

// ------------------------------------------- chercher / remplacer (apercu)

function echapperRegex(s) { return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }

/**
 * Apercu d'un chercher-remplacer. N'ECRIT RIEN.
 * -> { ok, motif, remplacement, fichiers: [{chemin, occurrences, extrait}], total, tronque }
 */
function apercuRemplacer(root, args) {
  const a = args || {};
  const motif = String(a.motif || a.search || '');
  const remplacement = String(a.remplacement !== undefined ? a.remplacement : (a.replace || ''));
  if (!motif) return { ok: false, ambigu: true, raison: 'motif de recherche manquant : je ne devine pas' };
  const extensions = a.extensions ? String(a.extensions).split(',').map((x) => x.trim()) : null;
  const liste = fichiers(root, { extensions: extensions, max: Math.min(Number(a.max) || MAX_FICHIERS, MAX_FICHIERS) });
  const fichiersTrouves = [];
  let total = 0;
  let tronque = false;
  for (const rel of liste) {
    if (fichiersTrouves.length >= 200) { tronque = true; break; }
    const abs = path.join(root, rel);
    let st = null;
    try { st = fs.statSync(abs); } catch (_) { continue; }
    if (!st.isFile() || st.size > MAX_TAILLE) continue;
    let txt = '';
    try { txt = fs.readFileSync(abs, 'utf8'); } catch (_) { continue; }
    if (txt.indexOf('\u0000') !== -1) continue; // binaire
    const occurrences = txt.split(motif).length - 1;
    if (!occurrences) continue;
    const i = txt.indexOf(motif);
    fichiersTrouves.push({ chemin: rel, occurrences: occurrences,
      extrait: txt.slice(Math.max(0, i - 40), i + motif.length + 40).replace(/\n/g, ' ') });
    total += occurrences;
  }
  return { ok: true, motif: motif, remplacement: remplacement, fichiers: fichiersTrouves,
    total: total, tronque: tronque, examines: liste.length,
    apercu: total > 0 && remplacement !== '' };
}

/**
 * Applique le chercher-remplacer dans la transaction E4-4 : instantane de TOUS
 * les fichiers vises, ecriture, verification ; un seul echec = tout revient.
 */
function appliquerRemplacer(root, args) {
  const a = args || {};
  const ap = apercuRemplacer(root, a);
  if (!ap.ok) return ap;
  if (!ap.total) return { ok: false, raison: 'motif absent du projet : rien a remplacer', apercu: ap };
  const chemins = ap.fichiers.map((f) => f.chemin);
  let tx = null;
  try { tx = transaction.debut(root, chemins); }
  catch (e) { return { ok: false, raison: 'transaction refusee : ' + String((e && e.message) || e), apercu: ap }; }
  // E4-5 : les octets ecrits comptent pour le quota de session.
  let octets = 0;
  for (const f of ap.fichiers) {
    let t = '';
    try { t = fs.readFileSync(path.join(root, f.chemin), 'utf8'); } catch (_) { continue; }
    octets += t.split(ap.motif).join(ap.remplacement).length;
  }
  const qa = quotas.avantEcriture(octets);
  if (!qa.ok) { transaction.restaurer(tx); return { ok: false, code: 'quota', raison: qa.error }; }
  quotas.noterEcriture(octets);
  const modifies = [];
  try {
    for (const f of ap.fichiers) {
      const abs = path.join(root, f.chemin);
      const avant = fs.readFileSync(abs, 'utf8');
      const apres = avant.split(ap.motif).join(ap.remplacement);
      if (apres === avant) continue;
      fs.writeFileSync(abs + '.e46tmp', apres, 'utf8');
      fs.renameSync(abs + '.e46tmp', abs);
      modifies.push(f.chemin);
    }
  } catch (e) {
    const r = transaction.restaurer(tx);
    return { ok: false, raison: 'ecriture impossible : ' + String((e && e.message) || e).slice(0, 140),
      restauration: r.detail, apercu: ap, modifies: [] };
  }
  const v = transaction.valider(tx);
  return { ok: true, modifies: modifies, total: ap.total, apercu: ap,
    detail: v.ok ? 'remplacement applique et valide (' + modifies.length + ' fichier(s))' : 'validation incomplete' };
}

// ------------------------------------------------------------ dependances

const MANIFESTES = ['package.json', 'pubspec.yaml', 'requirements.txt'];

function manifesteDe(root) {
  if (existe(path.join(root, 'package.json'))) return 'package.json';
  if (existe(path.join(root, 'pubspec.yaml'))) return 'pubspec.yaml';
  if (existe(path.join(root, 'requirements.txt'))) return 'requirements.txt';
  return null;
}

/**
 * Ajoute ou retire une dependance dans le MANIFESTE seulement.
 * Aucune installation, aucun appel reseau : le fichier est modifie et le diff
 * est rendu. L'installation reste a la charge de l'utilisateur (ou d'un
 * `bash` approuve separement, qui est un autre acte).
 */
function dependance(root, action, args) {
  const a = args || {};
  const nom = String(a.paquet || a.package || a.nom || '').trim();
  if (!nom) return { ok: false, ambigu: true, raison: 'nom du paquet manquant : je ne devine pas' };
  if (!/^@?[a-zA-Z0-9][a-zA-Z0-9._\/-]*(@[a-zA-Z0-9.^~*-]+)?$/.test(nom)) {
    return { ok: false, raison: 'nom de paquet invalide : ' + nom.slice(0, 60) };
  }
  const man = manifesteDe(root);
  if (!man) return { ok: false, raison: 'aucun manifeste reconnu (package.json, pubspec.yaml, ' +
    'requirements.txt) : rien ne sera installe' };
  if (man !== 'package.json' && action === 'add' && !a.version) {
    return { ok: false, ambigu: true,
      raison: 'version manquante pour ' + man + ' : je ne devine pas la version (ex. : 1.2.3)' };
  }
  const abs = path.join(root, man);
  let avant = '';
  try { avant = fs.readFileSync(abs, 'utf8'); } catch (e) {
    return { ok: false, raison: 'manifeste illisible : ' + String((e && e.message) || e).slice(0, 120) };
  }
  let apres = avant;
  if (man === 'package.json') {
    let j = null;
    try { j = JSON.parse(avant); } catch (e) { return { ok: false, raison: 'package.json invalide : ' + e.message.slice(0, 120) }; }
    const champ = a.dev === true ? 'devDependencies' : 'dependencies';
    if (!j[champ]) j[champ] = {};
    if (action === 'add') {
      if (j.dependencies && j.dependencies[nom] && champ !== 'dependencies') {
        return { ok: false, raison: nom + ' est deja une dependance de production (retirez-la d abord)' };
      }
      j[champ][nom] = String(a.version || 'latest').replace(/^[\^~]?/, '^');
    } else {
      let retire = false;
      for (const c of ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies']) {
        if (j[c] && j[c][nom]) { delete j[c][nom]; retire = true; }
      }
      if (!retire) return { ok: false, raison: nom + ' n est pas une dependance de ce manifeste' };
    }
    apres = JSON.stringify(j, null, 2) + '\n';
  } else if (man === 'pubspec.yaml') {
    const nomBase = nom.split('@')[0];
    const version = String(a.version || '').replace(/^[\^~]/, '');
    const lignes = avant.split('\n');
    if (action === 'add') {
      if (new RegExp('^\\s+' + echapperRegex(nomBase) + '\\s*:', 'm').test(avant)) {
        return { ok: false, raison: nomBase + ' est deja declare dans pubspec.yaml' };
      }
      let i = lignes.findIndex((l) => /^dependencies\s*:\s*$/.test(l));
      if (i === -1) return { ok: false, raison: 'bloc "dependencies:" introuvable dans pubspec.yaml' };
      lignes.splice(i + 1, 0, '  ' + nomBase + ': ' + version);
      apres = lignes.join('\n');
    } else {
      const avant2 = lignes.filter((l) => !new RegExp('^\\s+' + echapperRegex(nomBase) + '\\s*:').test(l));
      if (avant2.length === lignes.length) return { ok: false, raison: nomBase + ' n est pas declare' };
      apres = avant2.join('\n');
    }
  } else {
    const lignes = avant.split('\n').filter((l) => l.trim());
    const nomBase = nom.split('@')[0];
    if (action === 'add') {
      if (lignes.some((l) => l.split(/[=<>!~]/)[0].trim().toLowerCase() === nomBase.toLowerCase())) {
        return { ok: false, raison: nomBase + ' est deja present dans requirements.txt' };
      }
      lignes.push(nomBase + '==' + String(a.version));
      apres = lignes.join('\n') + '\n';
    } else {
      const garde = lignes.filter((l) => l.split(/[=<>!~]/)[0].trim().toLowerCase() !== nomBase.toLowerCase());
      if (garde.length === lignes.length) return { ok: false, raison: nomBase + ' n est pas present' };
      apres = garde.join('\n') + '\n';
    }
  }
  if (apres === avant) return { ok: false, raison: 'aucun changement a ecrire' };
  // E4-5 : les octets ecrits comptent pour le quota de session.
  const qm = quotas.avantEcriture(apres.length);
  if (!qm.ok) return { ok: false, code: 'quota', raison: qm.error };
  quotas.noterEcriture(apres.length);
  let tx = null;
  try { tx = transaction.debut(root, [man]); }
  catch (e) { return { ok: false, raison: 'transaction refusee : ' + String((e && e.message) || e) }; }
  try {
    fs.writeFileSync(abs + '.e46tmp', apres, 'utf8');
    fs.renameSync(abs + '.e46tmp', abs);
  } catch (e) {
    transaction.restaurer(tx);
    return { ok: false, raison: 'ecriture impossible : ' + String((e && e.message) || e).slice(0, 120) };
  }
  transaction.valider(tx);
  return { ok: true, manifeste: man, action: action, paquet: nom,
    lignes: apres.split('\n').length - avant.split('\n').length,
    detail: 'manifeste modifie, AUCUNE installation lancee (aucun reseau)' };
}

module.exports = {
  detecterTests, analyserSortieTests, enregistrerDernierEchec, lireDernierEchec,
  commandeRelanceEchec, cheminDernierEchec, detecterFormateur, commandeGit, GIT_SOUS,
  apercuRemplacer, appliquerRemplacer, dependance, manifesteDe, fichiers, MANIFESTES,
};
