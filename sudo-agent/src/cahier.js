'use strict';
/**
 * E3-1 : ANALYSE D'UN CAHIER DES CHARGES, SANS MODELE.
 *
 * Le moteur lit le texte de l'utilisateur et en tire, de facon deterministe :
 *   - les EXIGENCES (titres, listes, phrases), numerotees R1..Rn ;
 *   - le TYPE DE PROJET (Next.js, API Node/Express, Flutter, Python/FastAPI,
 *     site statique) avec la liste des indices qui ont servi ;
 *   - ce qui est HORS PERIMETRE de l'agent (deploiement, CI distante, materiel
 *     reel, paiement, comptes cloud) : ces exigences sont marquees
 *     "a faire par l'utilisateur", jamais silencieusement abandonnees ;
 *   - les AMBIGUITES (type inconnu, trop peu d'exigences) -> question a choix
 *     numerotes, jamais un choix par defaut.
 *
 * Aucun appel modele. Aucun fichier ecrit. Pur : tout est rendu dans l'objet.
 * ASCII only.
 */

const spec = require('./spec');

const TYPES = [
  { id: 'nextjs', libelle: 'Next.js (React)',
    mots: ['next.js', 'nextjs', 'next js', 'react', 'app router', 'page.tsx', 'jsx'] },
  { id: 'api-node', libelle: 'API Node/Express',
    mots: ['express', 'api rest', 'rest', 'node.js', 'nodejs', 'endpoint', 'routes', 'serveur http'] },
  { id: 'flutter', libelle: 'Flutter (Dart)',
    mots: ['flutter', 'dart', 'widget', 'material', 'android', 'ios'] },
  { id: 'python-fastapi', libelle: 'Python / FastAPI',
    mots: ['fastapi', 'python', 'flask', 'django', 'pytest', 'uvicorn'] },
  { id: 'statique', libelle: 'Site statique (HTML/CSS/JS)',
    mots: ['html', 'css', 'site statique', 'page web', 'javascript vanilla', 'statique'] },
];

// Hors perimetre de l'agent : il ne deploie pas, ne paie pas, ne branche pas de
// materiel. Le rapport le dit au lieu de faire semblant.
const HORS_PERIMETRE = [
  { motif: /\b(d[ée]ploi\w*|deploy\w*|mise en (ligne|production)|h[ée]berg\w*|vercel|netlify|heroku|railway)\b/i,
    raison: 'deploiement : a faire par l utilisateur' },
  { motif: /\b(ci\/cd|pipeline ci|github actions|gitlab ci|workflow ci)\b/i,
    raison: 'CI distante : a faire par l utilisateur' },
  { motif: /\b(imprimante|scanner|balance|douchette|lecteur code[- ]barre|arduino|raspberry|gps|nfc|rfid)\b/i,
    raison: 'materiel reel : a faire par l utilisateur' },
  { motif: /\b(paiement|stripe|paypal|facturation r[ée]elle|wave|orange money)\b/i,
    raison: 'paiement reel : a faire par l utilisateur' },
  { motif: /\b(sms|whatsapp|e-?mail r[ée]el|smtp|twilio)\b/i,
    raison: 'envoi reel de messages : a faire par l utilisateur' },
  { motif: /\b(base de donn[ée]es (distante|cloud)|aws|azure|gcp|supabase|firebase)\b/i,
    raison: 'service cloud : a faire par l utilisateur' },
];

function normaliser(t) {
  return String(t || '').replace(/\r\n/g, '\n').replace(/\u00a0/g, ' ');
}

/** Type de projet : indices comptes, jamais un choix silencieux. */
function motif(mot) {
  // Mot entier : "rest" ne doit pas se declencher dans "rester".
  const echappe = String(mot).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp('(^|[^a-z0-9])' + echappe + '($|[^a-z0-9])', 'i');
}

function detecterType(texte) {
  const bas = normaliser(texte).toLowerCase();
  const scores = TYPES.map((t) => {
    const trouves = t.mots.filter((m) => motif(m).test(bas));
    return { id: t.id, libelle: t.libelle, score: trouves.length, indices: trouves };
  }).sort((a, b) => b.score - a.score);
  const meilleur = scores[0];
  if (!meilleur || meilleur.score === 0) {
    return { ok: false, id: null, raison: 'aucun indice de techno dans le cahier',
      candidats: TYPES.map((t) => t.libelle) };
  }
  const exaequo = scores.filter((s) => s.score === meilleur.score && s.id !== meilleur.id);
  return {
    ok: true, id: meilleur.id, libelle: meilleur.libelle, indices: meilleur.indices,
    exaequo: exaequo.map((s) => s.id),
    ambigu: exaequo.length > 0,
    scores: scores.map((s) => s.id + ':' + s.score).join(' '),
  };
}

/** Exigences : on reutilise l'extraction deterministe de spec.js (listes,
 *  titres numerotes, cases a cocher) et on la COMPLETE par les phrases
 *  imperatives, pour qu'un cahier redige en paragraphes donne aussi des
 *  exigences. */
function extraireExigences(texte) {
  const t = normaliser(texte);
  const sections = spec.extractSections(t);
  let exigences = spec.extractRequirements(t, sections) || [];
  if (exigences.length < 6) {
    const vues = new Set(exigences.map((e) => e.text.toLowerCase()));
    const phrases = t.split(/(?<=[.!?])\s+|\n+/)
      .map((p) => p.replace(/^#+\s*/, '').trim())
      .filter((p) => p.length >= 25 && p.length <= 300);
    for (const p of phrases) {
      const cle = p.toLowerCase();
      if (vues.has(cle)) continue;
      vues.add(cle);
      exigences.push({ id: 'R' + (exigences.length + 1), text: p, section: null, source: 'phrase' });
      if (exigences.length >= 60) break;
    }
  }
  return exigences.map((e, i) => ({ id: 'R' + (i + 1), texte: String(e.text || e.texte || '').trim(),
    section: e.section === undefined ? null : e.section, source: e.source || 'det' }));
}


/**
 * Marque les exigences hors perimetre (motif + raison).
 * Le SCAN porte aussi sur les phrases du cahier qui ne sont pas des listes :
 * "il faudra deployer sur Vercel" n'est pas une puce, mais c'est bien une
 * demande - elle doit ressortir dans le rapport comme "a faire par vous".
 */
function classerHorsPerimetre(exigences, texteComplet) {
  const dans = [];
  const hors = [];
  const vues = new Set();
  for (const ex of exigences) {
    const hit = HORS_PERIMETRE.find((h) => h.motif.test(ex.texte));
    if (hit) {
      hors.push(Object.assign({}, ex, { horsPerimetre: true, raison: hit.raison }));
      vues.add(hit.raison);
    } else dans.push(Object.assign({}, ex, { horsPerimetre: false }));
  }
  if (texteComplet) {
    const phrases = String(texteComplet).split(/(?<=[.!?])\s+|\n+/).map((p) => p.trim()).filter(Boolean);
    for (const h of HORS_PERIMETRE) {
      if (vues.has(h.raison)) continue;
      const phrase = phrases.find((p) => h.motif.test(p));
      if (!phrase) continue;
      hors.push({ id: 'H' + (hors.length + 1), texte: phrase.slice(0, 200), section: null,
        source: 'scan', horsPerimetre: true, raison: h.raison });
      vues.add(h.raison);
    }
  }
  return { dans, hors, total: exigences.length + hors.filter((x) => x.source === 'scan').length };
}

/** Analyse complete. `choix` permet de lever une ambiguite (reponse numerotee). */
function analyser(texte, opts) {
  const o = opts || {};
  const brut = normaliser(texte);
  const mots = brut.split(/\s+/).filter(Boolean).length;
  const type = o.typeForce
    ? { ok: true, id: o.typeForce, libelle: o.typeForce, indices: ['force par l utilisateur'], ambigu: false }
    : detecterType(brut);
  const exigences = extraireExigences(brut);
  const classes = classerHorsPerimetre(exigences, brut);
  const ambiguites = [];
  if (!type.ok) {
    ambiguites.push({ code: 'type', question: 'Quel type de projet veux-tu ?',
      options: TYPES.map((t) => t.libelle) });
  } else if (type.ambigu) {
    ambiguites.push({ code: 'type_ambigu', question: 'Deux technologies se ressemblent dans le cahier. Laquelle ?',
      options: [type.libelle].concat(type.exaequo) });
  }
  if (classes.dans.length < 3) {
    ambiguites.push({ code: 'exigences', question: 'Le cahier ne contient presque pas d exigences verifiables. Que faire ?',
      options: ['construire ce qui est ecrit tel quel', 'ajouter des exigences par defaut du modele de projet'] });
  }
  return {
    ok: true,
    mots,
    caractereLong: mots >= 300 || spec.isLongSpec(brut),
    type,
    exigences: exigences,
    dansPerimetre: classes.dans,
    horsPerimetre: classes.hors,
    ambiguites,
    bloque: ambiguites.some((a) => a.code === 'type' || a.code === 'type_ambigu'),
    conventions: conventions(brut),
  };
}

/** Conventions lues dans le cahier (elles iront dans la fiche de chaque fichier). */
function conventions(texte) {
  const bas = String(texte || '').toLowerCase();
  const out = [];
  if (/\bascii\b/.test(bas)) out.push('ASCII seulement dans les sources');
  if (/\b(commentaire|commentaires)\b/.test(bas)) out.push('commenter les fonctions publiques');
  if (/\b(tests?|pytest|unittest|jest)\b/.test(bas)) out.push('fournir des tests executables');
  if (/\b(fran[cç]ais|en fran[cç]ais)\b/.test(bas)) out.push('textes en francais');
  if (/\b(2 espaces|indentation de 2|deux espaces)\b/.test(bas)) out.push('indentation 2 espaces');
  if (/\b(typescript|\.ts\b)/.test(bas)) out.push('TypeScript');
  if (!out.length) out.push('aucune convention explicite : conventions par defaut du type de projet');
  return out;
}

module.exports = { TYPES, HORS_PERIMETRE, analyser, detecterType, extraireExigences,
  classerHorsPerimetre, conventions };
