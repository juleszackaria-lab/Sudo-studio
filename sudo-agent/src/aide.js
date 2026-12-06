'use strict';
/**
 * E2-2 : AIDER LE MODELE (profils petit et standard).
 *
 * Quatre leviers, tous MESURABLES :
 *   1. schemas d'outils COURTS pour le profil petit, avec la mesure
 *      avant / apres (caracteres et estimation de tokens) ;
 *   2. PREFIXE STABLE place en tete (consigne systeme + carte du projet +
 *      exemples) : identique d'un tour a l'autre, donc le cache de prefixe du
 *      serveur peut servir. On rend l'empreinte du prefixe pour le prouver ;
 *   3. RECHERCHE LOCALE par index lexical (aucun appel modele) + CARTE
 *      compacte du projet : on ne met pas 200 fichiers dans le prompt ;
 *   4. exemples COURTS par format et temperature basse par profil.
 *
 * L'estimation de tokens est une ESTIMATION (4 caracteres par token) : elle est
 * notee comme telle partout. Aucun tokenizer n'est embarque.
 *
 * ASCII only, stdlib seulement.
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const IGNORES = new Set(['.git', 'node_modules', 'dist', 'build', 'out', 'target', 'coverage',
  '.next', '.nuxt', '.venv', 'venv', '__pycache__', '.cache', 'vendor', 'logs', '.arena']);
const EXT_INDEXEES = new Set(['.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx', '.json', '.md', '.py',
  '.dart', '.html', '.css', '.yml', '.yaml', '.ps1', '.sh', '.txt', '.toml', '.go', '.rs', '.java']);
const MAX_FICHIER_INDEXE = 256 * 1024;
const MAX_FICHIERS = 4000;

function approxTokens(s) {
  const n = String(s === undefined || s === null ? '' : s).length;
  return Math.ceil(n / 4);
}
function mesurer(s) {
  const c = String(s === undefined || s === null ? '' : s);
  return { caracteres: c.length, tokensEstimes: approxTokens(c), methode: 'estimation 4 car/token (pas de tokenizer)' };
}

// ------------------------------------------------- 1. schemas courts

const DESC_MAX = 60;

/**
 * Compacte des schemas OpenAI : une ligne par outil, description tronquee,
 * parametres obligatoires seulement. Retour : { schemas, avant, apres, gain }.
 */
function schemasCourts(schemas, opt) {
  // Tolerance : toOpenAISchema() rend un TABLEAU par nom d outil. Une liste
  // imbriquee ne doit pas produire de lignes vides (mesure faussee).
  schemas = [].concat.apply([], (schemas || []).map((x) => (Array.isArray(x) ? x : [x])));
  const o = opt || {};
  const max = Math.max(1, Math.min(40, Number(o.max) || 12));
  // Un meme nom peut revenir (variantes de schema) : on ne le paie qu'une fois.
  const vus = Object.create(null);
  const uniques = [];
  for (const s of (schemas || [])) {
    const nom = String((s && s.function && s.function.name) || '');
    if (!nom || vus[nom]) continue;
    vus[nom] = true;
    uniques.push(s);
  }
  const liste = uniques.slice(0, max);
  // Comparaison A EGALITE : avant = les memes outils, en schema complet.
  const avant = JSON.stringify(liste);
  const courts = liste.map((s) => {
    const f = (s && s.function) || {};
    const props = (f.parameters && f.parameters.properties) || {};
    const requis = (f.parameters && f.parameters.required) || [];
    const args = Object.keys(props).map((k) => k + ':' + String((props[k] && props[k].type) || 'any') +
      (requis.indexOf(k) === -1 ? '?' : '')).join(',');
    return {
      name: String(f.name || ''),
      desc: String(f.description || '').slice(0, DESC_MAX),
      args: args.slice(0, 160),
    };
  });
  const apres = courts.map((c) => c.name + '(' + c.args + ') : ' + c.desc).join('\n');
  const a = mesurer(avant);
  const b = mesurer(apres);
  return {
    schemas: courts, texte: apres, nombre: courts.length,
    avant: a, apres: b,
    gain: { caracteres: a.caracteres - b.caracteres, tokensEstimes: a.tokensEstimes - b.tokensEstimes,
      pourcent: a.caracteres ? Math.round((1 - b.caracteres / a.caracteres) * 100) : 0 },
  };
}

// ------------------------------------------------- 2. prefixe stable

/**
 * Construit le prefixe STABLE : ordre fixe (systeme, carte, exemples, consigne),
 * aucune donnee volatile (pas d'horodatage, pas de RAM libre) pour que le cache
 * de prefixe du serveur puisse reservir d'un tour a l'autre.
 * -> { texte, empreinte }
 */
function prefixeStable(parties) {
  const p = parties || {};
  const morceaux = [
    p.systeme ? String(p.systeme).trim() : '',
    p.carte ? ('CARTE DU PROJET\n' + String(p.carte).trim()) : '',
    p.exemples ? ('EXEMPLES\n' + String(p.exemples).trim()) : '',
    p.consigne ? String(p.consigne).trim() : '',
  ].filter(Boolean);
  const texte = morceaux.join('\n\n');
  const empreinte = crypto.createHash('sha256').update(texte).digest('hex').slice(0, 12);
  return { texte: texte, empreinte: empreinte, mesure: mesurer(texte),
    ordre: ['systeme', 'carte', 'exemples', 'consigne'].filter((k) => {
      if (k === 'carte') return !!p.carte;
      if (k === 'exemples') return !!p.exemples;
      return !!p[k === 'consigne' ? 'consigne' : 'systeme'];
    }) };
}

// ------------------------------------------------- 3. index lexical + carte

function lireDossier(root, opts) {
  const o = opts || {};
  const maxFichiers = Number(o.maxFichiers) || MAX_FICHIERS;
  const out = [];
  const pile = [''];
  while (pile.length && out.length < maxFichiers) {
    const rel = pile.pop();
    const abs = path.join(root, rel);
    let entrees = [];
    try { entrees = fs.readdirSync(abs, { withFileTypes: true }); } catch (_) { continue; }
    for (const e of entrees) {
      if (out.length >= maxFichiers) break;
      const r = rel ? (rel + '/' + e.name) : e.name;
      if (e.isDirectory()) {
        if (IGNORES.has(e.name) || e.name.startsWith('.arena')) continue;
        pile.push(r);
        continue;
      }
      const ext = path.extname(e.name).toLowerCase();
      if (!EXT_INDEXEES.has(ext)) continue;
      let st = null;
      try { st = fs.statSync(path.join(root, r)); } catch (_) { continue; }
      if (!st || st.size > MAX_FICHIER_INDEXE) continue;
      out.push({ chemin: r, taille: st.size });
    }
  }
  return out;
}

function mots(s) {
  return String(s || '').toLowerCase().split(/[^a-z0-9_]+/).filter((w) => w.length >= 2);
}

/**
 * Index lexical local : un fichier -> ses mots (chemin + contenu), sans appel
 * modele. Construit une fois, reutilisable pour toutes les questions du tour.
 */
function indexLexical(root, opts) {
  const fichiers = lireDossier(root, opts);
  const index = [];
  for (const f of fichiers) {
    let texte = '';
    try { texte = fs.readFileSync(path.join(root, f.chemin), 'utf8'); } catch (_) { texte = ''; }
    const sac = new Set(mots(f.chemin).concat(mots(texte)));
    index.push({ chemin: f.chemin, taille: f.taille, sac: sac,
      extrait: texte.slice(0, 400).replace(/\s+/g, ' ') });
  }
  return { racine: root, fichiers: index, nb: index.length };
}

/**
 * Recherche locale : renvoie les N fichiers les plus pertinents pour la question.
 * Score = mots de la question retrouves (chemin x3, contenu x1).
 */
function rechercher(index, requete, n) {
  const q = Array.from(new Set(mots(requete)));
  if (!q.length) return [];
  const res = [];
  for (const f of (index && index.fichiers) || []) {
    let score = 0;
    const cheminMots = new Set(mots(f.chemin));
    for (const w of q) {
      if (cheminMots.has(w)) score += 3;
      else if (f.sac.has(w)) score += 1;
    }
    if (score > 0) res.push({ chemin: f.chemin, score: score, extrait: f.extrait });
  }
  res.sort((a, b) => (b.score - a.score) || (a.chemin.length - b.chemin.length));
  return res.slice(0, Math.max(1, Math.min(20, Number(n) || 6)));
}

/** Carte compacte du projet : dossiers de premier niveau, types, entry points. */
function carteProjet(root) {
  const r = String(root || '');
  const dossiers = {};
  const extensions = {};
  let total = 0;
  const fichiers = lireDossier(r);
  for (const f of fichiers) {
    total += 1;
    const top = f.chemin.indexOf('/') === -1 ? '(racine)' : f.chemin.split('/')[0];
    dossiers[top] = (dossiers[top] || 0) + 1;
    const ext = path.extname(f.chemin).toLowerCase() || '(sans)';
    extensions[ext] = (extensions[ext] || 0) + 1;
  }
  const principaux = Object.keys(dossiers).sort((a, b) => dossiers[b] - dossiers[a]).slice(0, 8)
    .map((d) => d + '/' + dossiers[d]);
  const types = Object.keys(extensions).sort((a, b) => extensions[b] - extensions[a]).slice(0, 8)
    .map((e) => e + ':' + extensions[e]);
  const entrees = ['package.json', 'pyproject.toml', 'pubspec.yaml', 'Cargo.toml', 'go.mod',
    'src/index.js', 'src/main.js', 'backend/server.js', 'index.html']
    .filter((p) => { try { return fs.existsSync(path.join(r, p)); } catch (_) { return false; } });
  const texte = [
    'projet : ' + r.split(/[\\/]/).filter(Boolean).pop(),
    'fichiers indexes : ' + total,
    'dossiers : ' + (principaux.join(' ') || 'aucun'),
    'types : ' + (types.join(' ') || 'aucun'),
    'entrees connues : ' + (entrees.join(' ') || 'aucune'),
  ].join('\n');
  return { texte: texte, total: total, dossiers: principaux, types: types, entrees: entrees,
    mesure: mesurer(texte) };
}

// ------------------------------------------------- 4. exemples + temperature

const EXEMPLES = {
  fichier: [
    'BLOC FICHIER: src/couleur.css',
    ':root { --accent: #1f6feb; }',
    'FIN BLOC',
  ].join('\n'),
  edition: [
    'BLOC EDITION: src/app.js',
    'ANCIEN:',
    'const couleur = "#ff0000";',
    'NOUVEAU:',
    'const couleur = "#1f6feb";',
    'FIN BLOC',
  ].join('\n'),
  choix: [
    '1',
  ].join('\n'),
};

function exemples(format) {
  const f = String(format || 'mixte');
  const choix = f === 'choix' ? [EXEMPLES.choix] : [];
  const liste = f === 'fichier' ? [EXEMPLES.fichier]
    : f === 'edition' ? [EXEMPLES.edition]
      : f === 'choix' ? choix
        : [EXEMPLES.edition, EXEMPLES.fichier];
  return liste.join('\n\n');
}

/** Temperature par profil : basse pour les petits modeles (moins d invention). */
function temperature(profilId) {
  const p = String(profilId || '');
  if (p === 'petit' || p === 'prudent') return 0.1;
  if (p === 'standard') return 0.1;
  return 0.2;
}

/** Choix numerotes a partir d'une liste de fichiers (recherche locale). */
function choixNumerotes(resultats) {
  return (resultats || []).map((r, i) => (i + 1) + ') ' + r.chemin + ' (score ' + r.score + ')');
}

module.exports = {
  approxTokens, mesurer, schemasCourts, prefixeStable, indexLexical, rechercher,
  carteProjet, exemples, temperature, choixNumerotes, lireDossier, IGNORES,
};
