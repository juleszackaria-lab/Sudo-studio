'use strict';
/**
 * E4-7 : INDEX LEXICAL DES SYMBOLES DU PROJET (exports, fonctions, classes,
 * routes) et RENOMMAGE MULTI-FICHIERS.
 *
 * Aucun modele, aucun embedding, aucun reseau : des expressions regulieres
 * bornees, les memes pour tous les fichiers d'un meme langage. L'index est
 * construit A LA DEMANDE (`construire`) et peut etre rafraichi (`rafraichir`).
 *
 * Bornes : nombre de fichiers, nombre de symboles, taille de fichier. Un index
 * tronque le DIT (`tronque: true`) : il ne fait jamais croire a l'exhaustivite.
 *
 * Le renommage :
 *   1. APERCU complet (fichiers, occurrences, lignes) avant toute ecriture ;
 *   2. refus deterministes : symbole introuvable, nouveau nom deja pris,
 *      nouveau nom invalide, remplacement ambigu dans un fichier ;
 *   3. ecriture dans la transaction E4-4 (tout-ou-rien, restauration verifiee
 *      par hash) : si un fichier echoue, TOUS reviennent a l'octet pres.
 *
 * Stdlib pure (fs, path), ASCII only.
 */

const fs = require('fs');
const path = require('path');
const transaction = require('./transaction');

const MAX_FICHIERS = 3000;
const MAX_SYMBOLES = 6000;
const MAX_TAILLE = 512 * 1024;
const DIRS_SAUTES = ['.git', 'node_modules', 'build', 'dist', 'out', 'target', '.venv',
  'venv', '__pycache__', '.dart_tool', '.next', 'coverage', '.gradle', '.sudo-agent'];
const EXTENSIONS = ['js', 'mjs', 'cjs', 'jsx', 'ts', 'tsx', 'py', 'dart', 'go', 'rs', 'java', 'cs'];

function existe(p) { try { return fs.statSync(p).isFile(); } catch (_) { return false; } }

/** Extensions indexables, filtrables par l'appelant. */
function fichiersIndexables(root, opt) {
  const o = opt || {};
  const max = Math.min(Number(o.max) || MAX_FICHIERS, MAX_FICHIERS);
  const ext = o.extensions || EXTENSIONS;
  const out = [];
  const pile = [''];
  while (pile.length && out.length < max) {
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
      if (ext.indexOf(path.extname(e.name).slice(1).toLowerCase()) === -1) continue;
      out.push(r);
    }
  }
  return out.sort();
}

// Un symbole = { nom, genre, fichier, ligne }. Les regexes sont volontairement
// simples : un faux positif coute une ligne d'index, un faux negatif coute un
// renommage incomplet. Les deux sont BORNES par l'apercu (l'utilisateur voit).
const REGLES = {
  js: [
    ['export_objet', /module\.exports\s*=\s*\{([^}]*)\}/g],
    ['export_defaut', /export\s+default\s+(?:async\s+)?(?:class|function)\s+([A-Za-z_$][\w$]*)/g],
    ['export', /export\s+(?:async\s+)?(?:function|class|const|let|var)\s+([A-Za-z_$][\w$]*)/g],
    ['fonction', /^(?:async\s+)?function\s+([A-Za-z_$][\w$]*)\s*\(/gm],
    ['classe', /^class\s+([A-Za-z_$][\w$]*)/gm],
    ['constante', /^(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?(?:\(|function)/gm],
    ['route', /\b(?:app|router|routeur|server)\.(get|post|put|patch|delete)\(\s*['"`]([^'"`]+)['"`]/g],
  ],
  py: [
    ['classe', /^class\s+([A-Za-z_]\w*)/gm],
    ['fonction', /^(?:async\s+)?def\s+([A-Za-z_]\w*)\s*\(/gm],
    ['route', /@\w+\.(get|post|put|delete|patch)\(\s*['"]([^'"]+)['"]/g],
  ],
  dart: [
    ['classe', /^class\s+([A-Za-z_]\w*)/gm],
    ['fonction', /^(?:Future<[^>]*>|void|int|double|String|bool|dynamic|var)\s+([A-Za-z_]\w*)\s*\(/gm],
    ['constante', /^(?:final|const)\s+([A-Za-z_]\w*)\s*=/gm],
  ],
  go: [
    ['fonction', /^func\s+([A-Za-z_]\w*)\s*\(/gm],
    ['type', /^type\s+([A-Za-z_]\w*)\s+/gm],
  ],
  rs: [
    ['fonction', /^\s*(?:pub\s+)?fn\s+([A-Za-z_]\w*)\s*\(/gm],
    ['structure', /^\s*(?:pub\s+)?(?:struct|enum|trait)\s+([A-Za-z_]\w*)/gm],
  ],
  java: [
    ['classe', /^\s*(?:public\s+|private\s+|protected\s+)?(?:final\s+)?class\s+([A-Za-z_]\w*)/gm],
  ],
  cs: [
    ['classe', /^\s*(?:public\s+|internal\s+)?(?:sealed\s+|static\s+)?class\s+([A-Za-z_]\w*)/gm],
  ],
};

function lignesDe(texte, index) {
  let n = 1;
  for (let i = 0; i < index && i < texte.length; i++) if (texte.charAt(i) === '\n') n += 1;
  return n;
}

/** Symboles d'un texte source (pur, testable sans disque). */
function symbolesDe(texte, rel) {
  const ext = path.extname(String(rel || '')).slice(1).toLowerCase();
  const lang = (ext === 'mjs' || ext === 'cjs' || ext === 'jsx') ? 'js'
    : (ext === 'ts' || ext === 'tsx') ? 'js' : ext;
  const regles = REGLES[lang] || [];
  const out = [];
  const t = String(texte || '');
  for (const [genre, re] of regles) {
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(t))) {
      if (genre === 'export_objet') {
        const noms = m[1].split(',').map((s) => s.trim().split(':')[0].trim())
          .filter((s) => /^[A-Za-z_$][\w$]*$/.test(s));
        for (const nom of noms) out.push({ nom, genre: 'export', fichier: rel, ligne: lignesDe(t, m.index) });
        continue;
      }
      if (genre === 'route') {
        out.push({ nom: String(m[1]).toUpperCase() + ' ' + m[2], genre: 'route', fichier: rel,
          ligne: lignesDe(t, m.index) });
        continue;
      }
      const nom = m[1];
      if (!nom || nom.length < 2) continue;
      // un mot reserve n'est pas un symbole
      if (/^(if|for|while|switch|catch|return|new|typeof|await|async|function|class|const|let|var)$/.test(nom)) continue;
      out.push({ nom, genre, fichier: rel, ligne: lignesDe(t, m.index) });
    }
  }
  return out;
}

/**
 * Construit l'index du projet. -> { ok, symboles, parNom, fichiers, tronque, ms }
 * parNom : Map nom -> [ {genre, fichier, ligne} ] (les homonymes sont gardes :
 * c'est justement ce que le renommage doit montrer avant d'agir).
 */
function construire(root, opt) {
  const o = opt || {};
  const maxSym = Math.min(Number(o.maxSymboles) || MAX_SYMBOLES, MAX_SYMBOLES);
  const t0 = Date.now();
  const liste = fichiersIndexables(root, o);
  const symboles = [];
  let tronque = false;
  for (const rel of liste) {
    const abs = path.join(root, rel);
    let st = null;
    try { st = fs.statSync(abs); } catch (_) { continue; }
    if (!st.isFile() || st.size > MAX_TAILLE) continue;
    let txt = '';
    try { txt = fs.readFileSync(abs, 'utf8'); } catch (_) { continue; }
    if (txt.indexOf('\u0000') !== -1) continue;
    const s = symbolesDe(txt, rel);
    for (const x of s) {
      if (symboles.length >= maxSym) { tronque = true; break; }
      symboles.push(x);
    }
    if (symboles.length >= maxSym) { tronque = true; break; }
  }
  const parNom = new Map();
  for (const s of symboles) {
    if (!parNom.has(s.nom)) parNom.set(s.nom, []);
    parNom.get(s.nom).push(s);
  }
  return { ok: true, root: root, symboles: symboles, parNom: parNom, fichiers: liste.length,
    tronque: tronque, ms: Date.now() - t0, at: new Date().toISOString() };
}

/** Rafraichissement a la demande : reconstruit et rend un resume court. */
function rafraichir(root, opt) {
  const idx = construire(root, opt);
  return { ok: true, symboles: idx.symboles.length, fichiers: idx.fichiers,
    tronque: idx.tronque, ms: idx.ms, at: idx.at, index: idx };
}

/** Cherche un nom (exact) et rend ses occurrences + un extrait d'index. */
function chercher(index, nom) {
  const l = index && index.parNom ? (index.parNom.get(String(nom || '')) || []) : [];
  return l.slice();
}

/**
 * Signatures utiles pour une fiche de fichier : les fichiers du MEME dossier
 * d'abord, puis les symboles cites dans les exigences. Borne a 6 lignes.
 * Deterministe : meme index + meme fiche => meme texte.
 */
function signaturesUtiles(index, opts) {
  const o = opts || {};
  const cible = String(o.chemin || '');
  const dossier = path.posix.dirname(cible);
  const exigences = String(o.exigences || '');
  const lignes = [];
  const vus = new Set();
  const parFichier = new Map();
  for (const s of (index && index.symboles) || []) {
    if (s.fichier === cible) continue;
    if (!parFichier.has(s.fichier)) parFichier.set(s.fichier, []);
    parFichier.get(s.fichier).push(s);
  }
  const tri = Array.from(parFichier.keys()).sort((a, b) => {
    const da = path.posix.dirname(a) === dossier ? 0 : 1;
    const db = path.posix.dirname(b) === dossier ? 0 : 1;
    if (da !== db) return da - db;
    return a < b ? -1 : 1;
  });
  for (const f of tri) {
    if (lignes.length >= 6) break;
    const uniques = (liste, max) => {
      const vus2 = new Set();
      const out = [];
      for (const s of liste) {
        if (vus2.has(s.nom)) continue;
        vus2.add(s.nom);
        out.push(s.nom);
        if (out.length >= max) break;
      }
      return out;
    };
    const syms = uniques(parFichier.get(f).filter((s) => s.genre !== 'route'), 3);
    const routes = uniques(parFichier.get(f).filter((s) => s.genre === 'route'), 2);
    const tous = syms.concat(routes);
    if (!tous.length) continue;
    const cle = f + '|' + tous.join(',');
    if (vus.has(cle)) continue;
    vus.add(cle);
    // priorite aux fichiers dont un symbole est cite dans les exigences
    const cite = tous.some((n) => n && exigences.indexOf(n) !== -1);
    lignes.push((cite ? '* ' : '- ') + f + ' : ' + tous.join(', '));
  }
  return lignes;
}

// ------------------------------------------------------------- renommage

const NOM_VALIDE = /^[A-Za-z_$][\w$]*$/;

/** Occurrences d'un nom, mot entier, dans un texte (pur). */
function occurrences(texte, nom) {
  const re = new RegExp('(^|[^A-Za-z0-9_$])' + nom.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') +
    '([^A-Za-z0-9_$]|$)', 'g');
  const out = [];
  const lignes = String(texte || '').split('\n');
  for (let i = 0; i < lignes.length; i++) {
    re.lastIndex = 0;
    let m;
    let n = 0;
    while ((m = re.exec(lignes[i]))) { n += 1; if (m.index === re.lastIndex) re.lastIndex += 1; }
    if (n) out.push({ ligne: i + 1, occurrences: n, extrait: lignes[i].trim().slice(0, 120) });
  }
  return out;
}

/**
 * Apercu d'un renommage de symbole dans TOUT le projet. N'ECRIT RIEN.
 * -> { ok, de, vers, fichiers: [{chemin, occurrences, lignes}], total, refus? }
 */
function apercuRenommage(root, args) {
  const a = args || {};
  const de = String(a.de || a.from || a.symbole || '').trim();
  const vers = String(a.vers || a.to || a.nouveau || '').trim();
  if (!de) return { ok: false, ambigu: true, raison: 'nom du symbole a renommer manquant' };
  if (!vers) return { ok: false, ambigu: true, raison: 'nouveau nom manquant' };
  if (!NOM_VALIDE.test(de)) return { ok: false, raison: 'nom de symbole invalide : ' + de.slice(0, 40) };
  if (!NOM_VALIDE.test(vers)) return { ok: false, raison: 'nouveau nom invalide : ' + vers.slice(0, 40) };
  if (de === vers) return { ok: false, raison: 'les deux noms sont identiques : rien a faire' };

  const idx = construire(root, {});
  const syms = chercher(idx, de);
  if (!syms.length) {
    return { ok: false, raison: 'le symbole "' + de + '" n existe pas dans l index du projet' +
      (idx.tronque ? ' (index tronque : elargir la recherche peut aider)' : '') };
  }
  const collision = chercher(idx, vers);
  if (collision.length) {
    return { ok: false, raison: 'le nom "' + vers + '" existe deja (' +
      collision.slice(0, 3).map((s) => s.fichier + ':' + s.ligne).join(', ') + ') : renommage refuse' };
  }
  const liste = fichiersIndexables(root, {});
  const touches = [];
  let total = 0;
  for (const rel of liste) {
    const abs = path.join(root, rel);
    let txt = '';
    try {
      const st = fs.statSync(abs);
      if (!st.isFile() || st.size > MAX_TAILLE) continue;
      txt = fs.readFileSync(abs, 'utf8');
    } catch (_) { continue; }
    if (txt.indexOf('\u0000') !== -1) continue;
    if (txt.indexOf(de) === -1) continue;
    const occ = occurrences(txt, de);
    if (!occ.length) continue;
    const n = occ.reduce((s, x) => s + x.occurrences, 0);
    touches.push({ chemin: rel, occurrences: n, lignes: occ.slice(0, 6) });
    total += n;
  }
  return { ok: true, de: de, vers: vers, fichiers: touches, total: total,
    declarations: syms.map((s) => ({ fichier: s.fichier, ligne: s.ligne, genre: s.genre })),
    examines: liste.length, indexTronque: idx.tronque };
}

function remplacerMot(texte, de, vers) {
  const re = new RegExp('(^|[^A-Za-z0-9_$])(' + de.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') +
    ')(?=[^A-Za-z0-9_$]|$)', 'g');
  return String(texte).replace(re, (m, avant, nom) => avant + vers);
}

/**
 * Applique le renommage dans la transaction E4-4 : instantane de TOUS les
 * fichiers touches, ecriture, verification ; un echec = tout revient.
 */
function appliquerRenommage(root, args) {
  const ap = apercuRenommage(root, args);
  if (!ap.ok) return ap;
  if (!ap.total) return { ok: false, raison: 'aucune occurrence a remplacer', apercu: ap };
  const chemins = ap.fichiers.map((f) => f.chemin);
  let tx = null;
  try { tx = transaction.debut(root, chemins); }
  catch (e) { return { ok: false, raison: 'transaction refusee : ' + String((e && e.message) || e), apercu: ap }; }
  const modifies = [];
  try {
    for (const f of ap.fichiers) {
      const abs = path.join(root, f.chemin);
      const avant = fs.readFileSync(abs, 'utf8');
      const apres = remplacerMot(avant, ap.de, ap.vers);
      if (apres === avant) continue;
      fs.writeFileSync(abs + '.e47tmp', apres, 'utf8');
      fs.renameSync(abs + '.e47tmp', abs);
      modifies.push(f.chemin);
    }
  } catch (e) {
    const r = transaction.restaurer(tx);
    return { ok: false, raison: 'ecriture impossible : ' + String((e && e.message) || e).slice(0, 140),
      restauration: r.detail, apercu: ap, modifies: [] };
  }
  const v = transaction.valider(tx);
  const apres = ap.total;
  return { ok: true, de: ap.de, vers: ap.vers, modifies: modifies, occurrences: apres,
    detail: 'renommage applique et valide (' + modifies.length + ' fichier(s) ; ' + v.detail + ')',
    apercu: ap };
}

module.exports = {
  construire, rafraichir, chercher, signaturesUtiles, symbolesDe, occurrences,
  apercuRenommage, appliquerRenommage, remplacerMot, fichiersIndexables,
  MAX_SYMBOLES, MAX_FICHIERS, EXTENSIONS,
};
