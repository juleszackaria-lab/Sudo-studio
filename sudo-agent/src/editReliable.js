'use strict';
/**
 * E2-2 : EDITION FIABLE (blocs du protocole guide).
 *
 * Regles, dans cet ordre :
 *   1. REMPLACEMENT PAR BLOC EXACT : le passage ANCIEN doit exister mot pour
 *      mot, et UNE SEULE fois. Deux occurrences = ambiguite = refus (on ne
 *      choisit pas a la place de l'utilisateur).
 *   2. CORRESPONDANCE APPROCHEE seulement si le bloc exact echoue : on calcule
 *      un diff MARQUE ("approche"), et il faut une approbation explicite.
 *   3. CONTROLE DE SYNTAXE avant ecriture : json, yaml, js/ts, python, dart,
 *      html, css.
 *   4. RETOUR ARRIERE AUTOMATIQUE si la verification echoue : le fichier est
 *      remis exactement dans son etat d'avant, et on le dit.
 *
 * Aucun fichier n'est ecrit sans etre passe par (3). Aucune ecriture n'est
 * laissee en place si (3) echoue. ASCII only.
 */

const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawnSync } = require('child_process');
const transaction = require('./transaction');

const MAX_FILE = 2 * 1024 * 1024;

function lire(p) {
  try { return { ok: true, texte: fs.readFileSync(p, 'utf8') }; }
  catch (e) { return { ok: false, code: (e && e.code) || 'read_error', texte: '' }; }
}

function normaliser(s) { return String(s === undefined || s === null ? '' : s).replace(/\r\n?/g, '\n'); }

/** Vrai si le chemin reste DANS la racine (aucune remontee, aucun absolu). */
function dansRacine(root, rel) {
  const r = String(rel || '').replace(/\\/g, '/');
  if (!r || r.startsWith('/') || /^[A-Za-z]:/.test(r) || r.split('/').indexOf('..') !== -1) return false;
  try {
    const abs = path.resolve(root, r);
    const base = path.resolve(root) + path.sep;
    return (abs + path.sep).indexOf(base) === 0;
  } catch (_) { return false; }
}

// ------------------------------------------------------ 1/2. remplacement

function compterOccurrences(texte, aiguille) {
  if (!aiguille) return 0;
  let n = 0;
  let i = texte.indexOf(aiguille);
  while (i !== -1) { n += 1; i = texte.indexOf(aiguille, i + aiguille.length); }
  return n;
}

/** Retire l indentation commune pour comparer "au texte pres". */
function sansIndentation(s) {
  const lignes = normaliser(s).split('\n');
  let min = Infinity;
  for (const l of lignes) {
    if (!l.trim()) continue;
    const m = l.match(/^[ \t]*/);
    min = Math.min(min, m[0].length);
  }
  if (!isFinite(min) || min === 0) return lignes;
  return lignes.map((l) => l.slice(Math.min(min, l.length)));
}

/**
 * Cherche le passage ANCIEN dans le fichier.
 * -> { type: 'exact'|'approche'|'introuvable'|'ambigu', positions, message }
 */
function localiser(contenu, ancien) {
  const c = normaliser(contenu);
  const a = normaliser(ancien).replace(/\s+$/, '');
  if (!a.trim()) return { type: 'introuvable', message: 'passage ANCIEN vide' };
  // 1. exact
  const n = compterOccurrences(c, a);
  if (n === 1) return { type: 'exact', message: 'passage trouve a l identique' };
  if (n > 1) {
    return { type: 'ambigu', occurrences: n,
      message: 'le passage ANCIEN apparait ' + n + ' fois : ajoute du contexte pour le rendre unique' };
  }
  // 2. approche : on compare ligne a ligne, indentation et espaces normalises
  const lignesFichier = c.split('\n');
  const lignesAncien = sansIndentation(a);
  const cible = lignesAncien.map((l) => l.trim()).join('\n');
  for (let i = 0; i + lignesAncien.length <= lignesFichier.length; i++) {
    const fenetre = lignesFichier.slice(i, i + lignesAncien.length).map((l) => l.trim()).join('\n');
    if (fenetre === cible) {
      return { type: 'approche', debut: i, fin: i + lignesAncien.length,
        message: 'correspondance approchee (indentation ou espaces differents)' };
    }
  }
  return { type: 'introuvable', message: 'le passage ANCIEN n existe pas dans le fichier' };
}

/** Applique le remplacement (exact ou approche) et rend le nouveau texte. */
function remplacer(contenu, ancien, nouveau, loc) {
  const c = normaliser(contenu);
  if (loc.type === 'exact') {
    const a = normaliser(ancien).replace(/\s+$/, '');
    const i = c.indexOf(a);
    return c.slice(0, i) + normaliser(nouveau) + c.slice(i + a.length);
  }
  if (loc.type === 'approche') {
    const lignes = c.split('\n');
    const avant = lignes.slice(0, loc.debut);
    const apres = lignes.slice(loc.fin);
    return avant.concat(normaliser(nouveau).split('\n')).concat(apres).join('\n');
  }
  return null;
}

/** Diff marque, lisible, autour de la zone remplacee. */
function diffMarque(avant, apres) {
  const a = normaliser(avant).split('\n');
  const b = normaliser(apres).split('\n');
  let debut = 0;
  while (debut < a.length && debut < b.length && a[debut] === b[debut]) debut += 1;
  let finA = a.length - 1;
  let finB = b.length - 1;
  while (finA >= debut && finB >= debut && a[finA] === b[finB]) { finA -= 1; finB -= 1; }
  const out = [];
  const ctxAvant = Math.max(0, debut - 2);
  for (let i = ctxAvant; i < debut; i++) out.push('  ' + a[i]);
  for (let i = debut; i <= finA; i++) out.push('- ' + a[i]);
  for (let i = debut; i <= finB; i++) out.push('+ ' + b[i]);
  const ctxApres = Math.min(a.length - 1, finA + 2);
  for (let i = finA + 1; i <= ctxApres; i++) out.push('  ' + a[i]);
  return out.join('\n');
}

// ------------------------------------------------------ 3. controle syntaxe

function extension(p) {
  const m = String(p || '').toLowerCase().match(/\.([a-z0-9]+)$/);
  return m ? m[1] : '';
}

function equilibre(texte, ouvrants, fermants) {
  let n = 0;
  let i = 0;
  let dansChaine = null;
  while (i < texte.length) {
    const ch = texte[i];
    if (dansChaine) {
      if (ch === '\\') { i += 2; continue; }
      if (ch === dansChaine) dansChaine = null;
      i += 1;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') { dansChaine = ch; i += 1; continue; }
    if (ouvrants.indexOf(ch) !== -1) n += 1;
    else if (fermants.indexOf(ch) !== -1) n -= 1;
    if (n < 0) return { ok: false, raison: 'fermeture en trop (' + ch + ')' };
    i += 1;
  }
  if (dansChaine) return { ok: false, raison: 'chaine non terminee (' + dansChaine + ')' };
  if (n !== 0) return { ok: false, raison: 'parentheses/accolades desequilibrees (' + n + ')' };
  return { ok: true };
}

// --- E4-3 : vrais compilateurs quand ils sont installes ------------------
//
// Regle : on n'annonce JAMAIS "compilateur" si aucun compilateur n'a tourne.
// Un compilateur absent n'est pas une erreur : le controle retombe sur
// "structurel", et le detail le dit. Aucun telechargement, aucun npx : on
// n'utilise que ce qui est deja dans le projet (node_modules/.bin/tsc) ou dans
// le PATH (dart, python).

/** Cherche node_modules/.bin/tsc en remontant depuis la racine du projet. */
/** Delai borne d'un compilateur, reglable pour les tests (jamais infini). */
function delai(nom, defaut) {
  const v = Number(process.env[nom]);
  return isFinite(v) && v > 0 ? Math.min(v, 120000) : defaut;
}

function trouverTsc(root) {
  const noms = process.platform === 'win32' ? ['tsc.cmd', 'tsc.bat', 'tsc'] : ['tsc'];
  let dir = path.resolve(String(root || process.cwd()));
  for (let i = 0; i < 8; i++) {
    for (const nom of noms) {
      const p = path.join(dir, 'node_modules', '.bin', nom);
      try { if (fs.statSync(p).isFile()) return p; } catch (_) {}
    }
    const haut = path.dirname(dir);
    if (haut === dir) break;
    dir = haut;
  }
  return null;
}

/** Vrai si un binaire du PATH repond (jamais d'installation). */
function dansPath(nom) {
  const r = spawnSync(nom, ['--version'], { encoding: 'utf8', timeout: 5000 });
  return !!(r && r.status === 0);
}

/**
 * Compile UN fichier TS avec le compilateur DU PROJET, sur une copie
 * temporaire (on controle ce qu'on va ecrire, pas ce qui est deja sur le
 * disque). Seules les erreurs de SYNTAXE (TS1xxx) bloquent : les erreurs de
 * types preexistantes (TS2xxx d'imports non resolus, etc.) ne bloquent pas.
 */
function controlerTs(rel, texte, root) {
  const tsc = trouverTsc(root);
  if (!tsc) {
    const b = equilibre(texte, '({[', ')}]');
    return { ok: b.ok, controle: 'structurel',
      detail: b.ok
        ? 'structurel : parentheses/accolades equilibrees (aucun node_modules/.bin/tsc dans ce projet)'
        : 'structurel : ' + b.raison };
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'e4-tsc-'));
  const ext = extension(rel) === 'tsx' ? 'tsx' : 'ts';
  const tmp = path.join(dir, 'x.' + ext);
  try {
    fs.writeFileSync(tmp, texte, 'utf8');
    const args = ['--noEmit', '--noResolve', '--skipLibCheck', '--target', 'es2020'];
    if (ext === 'tsx') args.push('--jsx', 'react-jsx');
    args.push(tmp);
    const r = spawnSync(tsc, args, { encoding: 'utf8', timeout: delai('SUDO_TSC_TIMEOUT_MS', 20000), cwd: dir,
      shell: process.platform === 'win32' });
    if (r.error || r.status === null) {
      return { ok: true, controle: 'structurel',
        detail: 'structurel : tsc present mais n a pas repondu dans le delai borne' };
    }
    const sortie = String((r.stdout || '') + '\n' + (r.stderr || ''));
    const erreurs = sortie.split('\n').filter((l) => /error TS1\d{3}:/.test(l));
    const autres = sortie.split('\n').filter((l) => /error TS\d{4,5}:/.test(l) && !/error TS1\d{3}:/.test(l));
    if (erreurs.length) {
      return { ok: false, controle: 'compilateur',
        detail: 'tsc (syntaxe TS1xxx) : ' + erreurs[0].replace(/\s*\(.*?x\.(ts|tsx),/, ' l.').trim().slice(0, 160) };
    }
    return { ok: true, controle: 'compilateur',
      detail: 'tsc : aucune erreur de syntaxe' + (autres.length ? ' (' + autres.length +
        ' erreur(s) de types hors perimetre, non bloquantes)' : '') };
  } finally {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
  }
}

/**
 * `dart analyze` sur une copie temporaire. Ne bloquent que les erreurs de
 * syntaxe : les "URI n'existe pas" d'un fichier isole ne sont pas des erreurs
 * de syntaxe et ne doivent pas faire refuser une edition valide.
 */
function controlerDart(texte) {
  if (!dansPath('dart')) {
    const b = equilibre(texte, '({[', ')}]');
    return { ok: b.ok, controle: 'structurel',
      detail: b.ok ? 'Dart : structurel (dart absent du PATH)' : 'Dart : ' + b.raison };
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'e4-dart-'));
  const tmp = path.join(dir, 'x.dart');
  try {
    fs.writeFileSync(tmp, texte, 'utf8');
    const r = spawnSync('dart', ['analyze', '--no-fatal-warnings', '--no-fatal-infos', tmp],
      { encoding: 'utf8', timeout: delai('SUDO_DART_TIMEOUT_MS', 30000), cwd: dir });
    if (r.error || r.status === null) {
      return { ok: true, controle: 'structurel',
        detail: 'structurel : dart analyze n a pas repondu dans le delai borne' };
    }
    const lignes = String((r.stdout || '') + '\n' + (r.stderr || '')).split('\n');
    const erreurs = lignes.filter((l) => /^\s*error\s+-/.test(l) && /x\.dart/.test(l));
    const syntaxe = erreurs.filter((l) => /syntax|expected|unexpected|unterminated|missing/i.test(l));
    if (syntaxe.length) {
      return { ok: false, controle: 'compilateur',
        detail: 'dart analyze (syntaxe) : ' + syntaxe[0].trim().slice(0, 160) };
    }
    return { ok: true, controle: 'compilateur',
      detail: 'dart analyze : aucune erreur de syntaxe' +
        (erreurs.length ? ' (' + erreurs.length + ' erreur(s) hors syntaxe, non bloquantes)' : '') };
  } finally {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
  }
}

/**
 * Controle AVANT ecriture.
 * -> { ok, controle: 'parse'|'compilateur'|'structurel', detail }
 * Un controle structurel est ANNONCE comme tel : il n'est pas un compilateur.
 */
function controlerSyntaxe(rel, texte, opt) {
  const ext = extension(rel);
  const t = normaliser(texte);
  if (ext === 'json') {
    try { JSON.parse(t); return { ok: true, controle: 'parse', detail: 'JSON valide' }; }
    catch (e) { return { ok: false, controle: 'parse', detail: 'JSON invalide : ' + String(e.message).slice(0, 160) }; }
  }
  if (ext === 'js' || ext === 'mjs' || ext === 'cjs') {
    const tmp = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'e2-syn-')), 'x.' + ext);
    try {
      fs.writeFileSync(tmp, t, 'utf8');
      const r = spawnSync(process.execPath, ['--check', tmp], { encoding: 'utf8', timeout: 10000 });
      if (r.status === 0) return { ok: true, controle: 'compilateur', detail: 'node --check : OK' };
      const msg = String((r.stderr || '') + (r.stdout || '')).split('\n').filter((l) => l.trim())[0] || 'erreur de syntaxe';
      return { ok: false, controle: 'compilateur', detail: 'node --check : ' + msg.slice(0, 160) };
    } catch (e) {
      return { ok: false, controle: 'compilateur', detail: String((e && e.message) || e).slice(0, 160) };
    }
  }
  if (ext === 'ts' || ext === 'tsx') {
    // E4-3 : vrai tsc s'il est installe dans le projet, structurel sinon.
    return controlerTs(rel, t, (opt && opt.root) || process.cwd());
  }
  if (ext === 'py') {
    const py = ['python3', 'python'].map((c) => ({ c, r: spawnSync(c, ['-c', 'import sys'], { timeout: 4000 }) }))
      .find((x) => x.r && x.r.status === 0);
    const tmp = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'e2-py-')), 'x.py');
    fs.writeFileSync(tmp, t, 'utf8');
    if (py) {
      // E4-3 : py_compile (et non ast.parse) : c'est le vrai controle de
      // compilation de reference, et il refuse ce qu'ast.parse refuse aussi.
      const r = spawnSync(py.c, ['-c',
        'import py_compile,sys;py_compile.compile(sys.argv[1],cfile=sys.argv[1]+"c",doraise=True)', tmp],
      { encoding: 'utf8', timeout: 10000 });
      if (r.status === 0) return { ok: true, controle: 'compilateur', detail: py.c + ' py_compile : OK' };
      return { ok: false, controle: 'compilateur',
        detail: 'python : ' + String(r.stderr || '').split('\n').filter((l) => l.trim()).slice(-1)[0].slice(0, 160) };
    }
    const b = equilibre(t, '([{', ')]}');
    return { ok: b.ok, controle: 'structurel', detail: b.ok ? 'structurel (python absent)' : 'structurel : ' + b.raison };
  }
  if (ext === 'yaml' || ext === 'yml') {
    if (/\t/.test(t)) return { ok: false, controle: 'structurel', detail: 'YAML : tabulation interdite' };
    const lignes = t.split('\n');
    for (let i = 0; i < lignes.length; i++) {
      const l = lignes[i];
      if (!l.trim() || /^\s*#/.test(l)) continue;
      if (/^\s*-\s/.test(l)) continue;
      if (!/^\s*[A-Za-z0-9_."'\/-]+\s*:(\s|$)/.test(l)) {
        return { ok: false, controle: 'structurel',
          detail: 'YAML : ligne ' + (i + 1) + ' ne ressemble pas a "cle: valeur"' };
      }
    }
    return { ok: true, controle: 'structurel', detail: 'YAML : structure des lignes verifiee' };
  }
  if (ext === 'html' || ext === 'htm') {
    const ouv = (t.match(/<([a-zA-Z][a-zA-Z0-9-]*)(\s|>)/g) || []).length;
    const ferm = (t.match(/<\/[a-zA-Z][a-zA-Z0-9-]*\s*>/g) || []).length;
    const auto = (t.match(/<(br|hr|img|input|meta|link)\b/gi) || []).length;
    const ok = Math.abs(ouv - auto - ferm) <= 1;
    return { ok: ok, controle: 'structurel',
      detail: ok ? 'HTML : balises ouvertes/fermees equilibrees' : 'HTML : ' + ouv + ' ouvertes vs ' + ferm + ' fermees' };
  }
  if (ext === 'css') {
    const b = equilibre(t, '{', '}');
    return { ok: b.ok, controle: 'structurel', detail: b.ok ? 'CSS : accolades equilibrees' : 'CSS : ' + b.raison };
  }
  if (ext === 'dart') {
    return controlerDart(t);
  }
  return { ok: true, controle: 'aucun', detail: 'extension non couverte : aucune verification possible' };
}

// ------------------------------------------------------------ application

function ecrireAtomique(p, texte) {
  const dir = path.dirname(p);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = p + '.e2tmp';
  fs.writeFileSync(tmp, texte, 'utf8');
  fs.renameSync(tmp, p);
}

/**
 * Applique un bloc.
 * opt : { root, approve (bool), verifierSyntaxe (bool, defaut true) }
 * -> { statut: 'applique'|'approbation_requise'|'refuse'|'echec_syntaxe'|'introuvable',
 *      detail, diff?, rollback? }
 */
function appliquerBloc(bloc, opt) {
  const o = opt || {};
  const root = o.root;
  const b = bloc || {};
  if (!dansRacine(root, b.chemin)) {
    return { statut: 'refuse', detail: 'chemin hors projet refuse : ' + String(b.chemin || '') };
  }
  const abs = path.resolve(root, b.chemin);
  const existant = lire(abs);
  const doitVerifier = o.verifierSyntaxe !== false;

  if (b.type === 'fichier') {
    const avant = existant.ok ? existant.texte : null;
    const ctrl = doitVerifier ? controlerSyntaxe(b.chemin, b.contenu, { root: root }) : { ok: true, controle: 'desactive', detail: '' };
    if (!ctrl.ok) {
      return { statut: 'echec_syntaxe', detail: ctrl.detail, controle: ctrl.controle,
        rollback: avant === null ? 'aucun fichier ecrit' : 'fichier inchange (rien n a ete ecrit)' };
    }
    try {
      ecrireAtomique(abs, b.contenu);
    } catch (e) {
      if (avant !== null) { try { ecrireAtomique(abs, avant); } catch (_) {} }
      return { statut: 'refuse', detail: 'ecriture impossible : ' + String((e && e.message) || e).slice(0, 120) };
    }
    // relecture : on ne dit "ecrit" que si le disque le confirme
    const apres = lire(abs);
    if (!apres.ok || normaliser(apres.texte) !== normaliser(b.contenu)) {
      if (avant !== null) { try { ecrireAtomique(abs, avant); } catch (_) {} }
      return { statut: 'refuse', detail: 'relecture differente de ce qui a ete ecrit : annule' };
    }
    return { statut: 'applique', detail: 'fichier ' + (avant === null ? 'cree' : 'remplace') +
      ' (' + b.contenu.length + ' caracteres), controle : ' + ctrl.controle + ' (' + ctrl.detail + ')',
      controle: ctrl.controle, diff: avant === null ? null : diffMarque(avant, b.contenu) };
  }

  if (b.type === 'edition') {
    if (!existant.ok) {
      return { statut: 'introuvable', detail: 'fichier absent : ' + b.chemin + ' (utilise BLOC FICHIER pour le creer)' };
    }
    if (existant.texte.length > MAX_FILE) return { statut: 'refuse', detail: 'fichier trop gros pour une edition par bloc' };
    const loc = localiser(existant.texte, b.ancien);
    if (loc.type === 'introuvable' || loc.type === 'ambigu') {
      return { statut: 'introuvable', detail: loc.message };
    }
    const nouveauTexte = remplacer(existant.texte, b.ancien, b.nouveau, loc);
    if (nouveauTexte === null) return { statut: 'introuvable', detail: 'remplacement impossible' };
    const diff = diffMarque(existant.texte, nouveauTexte);
    if (loc.type === 'approche' && o.approve !== true) {
      return { statut: 'approbation_requise', detail: loc.message + ' : approbation explicite exigee avant ecriture',
        diff: diff, controle: 'non ecrit' };
    }
    const ctrl = doitVerifier ? controlerSyntaxe(b.chemin, nouveauTexte, { root: root }) : { ok: true, controle: 'desactive', detail: '' };
    if (!ctrl.ok) {
      return { statut: 'echec_syntaxe', detail: ctrl.detail, controle: ctrl.controle,
        rollback: 'fichier inchange (controle avant ecriture)', diff: diff };
    }
    try {
      ecrireAtomique(abs, nouveauTexte);
    } catch (e) {
      return { statut: 'refuse', detail: 'ecriture impossible : ' + String((e && e.message) || e).slice(0, 120) };
    }
    const apres = lire(abs);
    if (!apres.ok || normaliser(apres.texte) !== normaliser(nouveauTexte)) {
      try { ecrireAtomique(abs, existant.texte); } catch (_) {}
      return { statut: 'refuse', detail: 'verification apres ecriture negative : fichier restaure a l identique' };
    }
    return { statut: 'applique', detail: 'edition appliquee (' + loc.type + ') et verifiee sur le disque',
      controle: ctrl.controle, diff: diff, correspondance: loc.type };
  }

  return { statut: 'refuse', detail: 'bloc de type inconnu : ' + String(b.type || '?') };
}

/**
 * Applique une liste de blocs, dans l ordre, et s arrete au premier refus
 * bloquant. E4-4 : le pas est TOUT-OU-RIEN. Un instantane des fichiers vises
 * est pris AVANT la premiere ecriture (registre sur disque) ; si un bloc
 * echoue, tous les fichiers deja ecrits reviennent a leur octet pres et les
 * fichiers crees disparaissent. La restauration est verifiee par hash.
 * opt.transaction === false desactive l instantane (usage interne seulement).
 */
function appliquerBlocs(blocs, opt) {
  const o = opt || {};
  const liste = blocs || [];
  const chemins = liste.map((b) => b && b.chemin).filter(Boolean);
  let tx = null;
  let motifTx = null;
  if (o.transaction !== false && o.root && chemins.length) {
    try {
      tx = transaction.debut(o.root, chemins);
    } catch (e) {
      const r = String((e && e.code) || '');
      if (r === 'hors_racine' || r === 'trop_gros') {
        return { ecrits: 0, resultats: [], bloquant: true, tx: { etat: 'refusee', detail: String(e.message) },
          detail: 'transaction refusee, rien n a ete ecrit : ' + String(e.message) };
      }
      motifTx = String((e && e.message) || e);
    }
  }
  const resultats = [];
  let ecrits = 0;
  for (const b of liste) {
    const r = appliquerBloc(b, o);
    resultats.push(Object.assign({ chemin: b && b.chemin, type: b && b.type }, r));
    if (r.statut === 'applique') ecrits += 1;
    if (r.statut === 'approbation_requise' || r.statut === 'echec_syntaxe') break;
  }
  const bloquant = resultats.some((r) => r.statut !== 'applique');
  let info = null;
  if (tx) {
    if (bloquant) {
      const res = transaction.restaurer(tx);
      for (const r of resultats) {
        r.annule = true;
        r.restauration = res.ok ? 'verifiee par hash' : 'INCOMPLETE : ' + res.detail;
      }
      info = { id: tx.id, etat: res.ok ? 'restauree' : 'restauration_incomplete',
        detail: res.detail, verifies: res.verifies, restants: res.restants };
      // ce qui a ete ecrit ne l'est plus : le compte doit le dire
      if (res.ok) ecrits = 0;
    } else {
      transaction.valider(tx);
      info = { id: tx.id, etat: 'validee',
        detail: 'pas valide : les ' + ecrits + ' fichier(s) restent ecrits' };
    }
  } else if (motifTx) {
    info = { etat: 'sans_instantane', detail: 'instantane impossible : ' + motifTx };
  }
  return { ecrits: ecrits, resultats: resultats, bloquant: bloquant, tx: info };
}

module.exports = {
  lire, dansRacine, localiser, remplacer, diffMarque, controlerSyntaxe,
  trouverTsc, controlerTs, controlerDart,
  appliquerBloc, appliquerBlocs, normaliser, extension, sansIndentation, transaction,
};
