'use strict';
/**
 * E2-2 : PROTOCOLE GUIDE.
 *
 * Pour les profils "petit" et "standard" (protocole texte_guide), le modele ne
 * produit PLUS de JSON d'appel d'outil. Le moteur lui pose des questions
 * etroites et execute lui-meme. Trois formes seulement :
 *
 *   (a) CHOIX     : "Quelle action ? 1) lire 2) creer 3) modifier"
 *                   -> le modele repond un numero (ou son libelle).
 *   (b) CHAMP     : "CHAMP: chemin" puis la valeur sur la ligne suivante.
 *   (c) BLOC      : un fichier entier, ou une paire ANCIEN / NOUVEAU, entre
 *                   marqueurs simples que le moteur sait lire sans ambiguite.
 *
 * Le format de secours historique ("FICHIER: chemin" ... "FIN FICHIER")
 * reste accepte : il est REPARE (marqueurs manquants, cles markdown, CRLF,
 * chemin dans une phrase) au lieu d'etre abandonne. Il rendait files=0 chars=13
 * parce qu'un "AUCUN FICHIER" ou une reponse vide etait traite comme un succes.
 *
 * Ce module est PUR : il n'ecrit rien, n'appelle rien. L'ecriture et la
 * verification vivent dans editReliable.js / verifyLoop.js.
 *
 * ASCII only.
 */

const MAX_BLOCS = 8;
const MAX_CHARS = 512 * 1024;

// --------------------------------------------------------------- (a) choix

/** Question a choix numerotes : courte, fermee, sans ambiguite. */
function askChoice(question, options, opt) {
  const o = opt || {};
  const liste = (options || []).map((op, i) => {
    const lib = typeof op === 'string' ? op : (op && (op.libelle || op.id)) || '';
    return '  ' + (i + 1) + ') ' + String(lib).slice(0, 80);
  });
  return [
    String(question || 'Que faire ?').slice(0, 200),
    liste.join('\n'),
    '',
    'Reponds UNIQUEMENT par le NUMERO de ton choix (' + (o.defaut ? 'defaut : ' + o.defaut : '1 a ' + (options || []).length) + ').',
  ].join('\n');
}

const MOTS_NOMBRES = {
  un: 1, une: 1, deux: 2, trois: 3, quatre: 4, cinq: 5, six: 6, sept: 7, huit: 8,
  neuf: 9, dix: 10, premier: 1, premiere: 1, second: 2, seconde: 2, deuxieme: 2,
  troisieme: 3, quatrieme: 4, cinquieme: 5,
};

/**
 * Lit une reponse a choix. Tolerant mais VERROUILLE :
 *  "2", "(2)", "option 2", "2)", "la deuxieme", "3 - creer", "creer"
 *  -> { index (1-based), libelle, raison }
 * Une reponse hors bornes ou vide ne choisit RIEN (jamais de defaut silencieux).
 */
function parseChoice(text, options) {
  const opts = options || [];
  const brut = String(text === undefined || text === null ? '' : text).trim();
  if (!brut) return { ok: false, raison: 'reponse vide' };
  const n = opts.length;
  // 1. un nombre isole en debut de reponse (ou entre parentheses)
  const m = brut.match(/^[^0-9]{0,12}?\(?\s*(\d{1,2})\s*\)?/);
  if (m) {
    const i = parseInt(m[1], 10);
    if (i >= 1 && i <= n) return { ok: true, index: i, libelle: libelleDe(opts[i - 1]) };
    return { ok: false, raison: 'numero hors bornes (' + i + ' hors 1..' + n + ')' };
  }
  // 2. le libelle lui-meme, s'il est UNIQUE : le texte de l'option est plus sur
  //    qu'un mot-nombre ("modifier un fichier" contient "un").
  const bas = brut.toLowerCase().replace(/\s+/g, ' ');
  const trouves = opts.map((o, i) => ({ i: i + 1, lib: String(libelleDe(o)).toLowerCase().replace(/\s+/g, ' ') }))
    .filter((x) => x.lib && bas.indexOf(x.lib) !== -1);
  if (trouves.length === 1) return { ok: true, index: trouves[0].i, libelle: libelleDe(opts[trouves[0].i - 1]) };
  // 3. un mot-nombre ("la deuxieme option")
  const mots = brut.toLowerCase().match(/[a-z]+/g) || [];
  for (const w of mots) {
    if (MOTS_NOMBRES[w] && MOTS_NOMBRES[w] <= n) {
      return { ok: true, index: MOTS_NOMBRES[w], libelle: libelleDe(opts[MOTS_NOMBRES[w] - 1]) };
    }
  }
  return { ok: false, raison: 'aucun choix identifiable dans "' + brut.slice(0, 40) + '"' };
}

function libelleDe(o) { return typeof o === 'string' ? o : (o && (o.libelle || o.id)) || ''; }

// --------------------------------------------------------------- (b) champ

/** Question a champ unique : nom, aide courte, une valeur par ligne. */
function askField(nom, aide, opt) {
  const o = opt || {};
  return [
    'CHAMP: ' + String(nom || 'valeur'),
    aide ? ('(' + String(aide).slice(0, 200) + ')') : '',
    o.exemple ? ('Exemple : ' + String(o.exemple).slice(0, 120)) : '',
    '',
    'Reponds par la VALEUR seule, sur une seule ligne, sans phrase autour.',
  ].filter(Boolean).join('\n');
}

/** Lit un champ : "CHAMP: x\nvaleur" ou la valeur seule. */
function parseField(text, nom) {
  const brut = String(text === undefined || text === null ? '' : text).replace(/```[a-z0-9_+-]*\s*/gi, '').replace(/```/g, '');
  const lignes = brut.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (!lignes.length) return { ok: false, raison: 'valeur vide' };
  const attendu = String(nom || '').toLowerCase();
  for (let i = 0; i < lignes.length; i++) {
    const m = lignes[i].match(/^([A-Za-z_ ]{1,40})\s*:\s*(.*)$/);
    if (m && m[1].trim().toLowerCase() === attendu && m[2].trim()) {
      return { ok: true, valeur: m[2].trim() };
    }
    if (m && m[1].trim().toLowerCase() === attendu && !m[2].trim() && lignes[i + 1]) {
      return { ok: true, valeur: lignes[i + 1] };
    }
    // Enseigne du protocole : "CHAMP: chemin" puis la valeur sur la ligne
    // suivante (le modele recopie l etiquette, pas le nom du champ).
    if (m && m[1].trim().toLowerCase() === 'champ' && lignes[i + 1]) {
      return { ok: true, valeur: lignes[i + 1] };
    }
  }
  // pas d etiquette : on accepte une valeur seule, mais jamais une phrase longue
  const candidates = lignes.filter((l) => !/^[A-Za-z_ ]{1,40}\s*:\s*$/.test(l));
  const seul = (candidates[0] || '').replace(/^[`'"-]+|[`'"]+$/g, '').trim();
  if (seul && seul.length <= 200 && !/[.!?]\s/.test(seul)) return { ok: true, valeur: seul };
  return { ok: false, raison: 'aucune valeur exploitable pour "' + nom + '"' };
}

// --------------------------------------------------------------- (c) bloc

/** Consigne du format BLOC (fichier entier ou paire ANCIEN / NOUVEAU). */
function consigneBloc(mode) {
  const commun = [
    'Reponds UNIQUEMENT avec un ou plusieurs BLOCS, sans phrase avant ni apres.',
    'Un BLOC commence par une ligne BLOC FICHIER: <chemin relatif> ou BLOC EDITION: <chemin relatif>,',
    'et se termine par la ligne FIN BLOC.',
  ];
  if (mode === 'edition') {
    return commun.concat([
      '',
      'Pour MODIFIER un fichier existant, recopie EXACTEMENT le passage a remplacer :',
      'BLOC EDITION: src/app.js',
      'ANCIEN:',
      '<lignes exactes a remplacer, copiees du fichier>',
      'NOUVEAU:',
      '<lignes de remplacement>',
      'FIN BLOC',
      '',
      'Le passage ANCIEN doit exister mot pour mot dans le fichier.',
      'Si tu dois creer un fichier, utilise BLOC FICHIER.',
    ]).join('\n');
  }
  return commun.concat([
    '',
    'Pour CREER ou REMPLACER un fichier entier :',
    'BLOC FICHIER: src/nouveau.js',
    '<contenu COMPLET du fichier>',
    'FIN BLOC',
    '',
    'Les chemins sont relatifs au projet. N ecris aucun chemin absolu.',
    'Si aucun fichier ne doit etre touche, reponds par une seule ligne : AUCUN BLOC',
  ]).join('\n');
}

/** Consigne a choix + bloc : la forme complete utilisee par le moteur. */
function promptGuided(task, opt) {
  const o = opt || {};
  return [
    'Tu es un moteur d execution. Tu ne discutes pas, tu produis ce qui est demande.',
    o.prefixe ? String(o.prefixe).slice(0, 4000) : '',
    '',
    'TACHE : ' + String(task || '').slice(0, 1200),
    '',
    consigneBloc(o.mode || 'mixte'),
  ].filter(Boolean).join('\n');
}

function stripPreamble(text) {
  let s = String(text === undefined || text === null ? '' : text);
  s = s.replace(/\r\n?/g, '\n');
  // cloture markdown eventuelle (```js ... ```) : les marqueurs BLOC restent
  // lisibles apres retrait, on ne perd pas le contenu.
  s = s.replace(/```[A-Za-z0-9_+.-]*[ \t]*\n/g, '').replace(/```/g, '');
  return s;
}

const RE_DEBUT_FICHIER = /^\s*(?:#{0,3}\s*)?BLOC\s+FICHIER\s*:\s*(.+?)\s*$/i;
const RE_DEBUT_EDITION = /^\s*(?:#{0,3}\s*)?BLOC\s+EDITION\s*:\s*(.+?)\s*$/i;
// format historique, garde pour compatibilite (et repare)
const RE_DEBUT_LEGACY = /^\s*(?:#{0,3}\s*)?(?:FICHIER|FILE)\s*:\s*(.+?)\s*$/i;
const RE_FIN = /^\s*(?:FIN\s+BLOC|FIN\s+FICHIER|END\s+FILE|END\s+BLOCK)\s*\.?\s*$/i;
const RE_ANCIEN = /^\s*ANCIEN\s*:\s*$/i;
const RE_NOUVEAU = /^\s*NOUVEAU\s*:\s*$/i;

function cheminSain(p) {
  const s = String(p || '').trim().replace(/[`'"]/g, '').replace(/\\/g, '/');
  if (!s) return { ok: false, raison: 'chemin vide' };
  if (s.startsWith('/') || /^[A-Za-z]:/.test(s)) return { ok: false, raison: 'chemin absolu refuse (' + s + ')' };
  if (s.split('/').indexOf('..') !== -1) return { ok: false, raison: 'remontee de dossier refusee (' + s + ')' };
  return { ok: true, chemin: s.replace(/^\.\//, '') };
}

/**
 * Analyse une reponse guidee.
 * -> { ok, blocs: [{ type:'fichier'|'edition', chemin, contenu?, ancien?, nouveau? }],
 *      refused: [..], reason, format: 'bloc'|'legacy'|'aucun' }
 * Aucune ecriture. Les chemins sont normalises et verifies.
 */
function parseBlocs(text) {
  const brut = stripPreamble(text);
  if (!brut.trim()) return { ok: false, blocs: [], refused: [], reason: 'reponse vide', format: 'aucun' };
  if (/^\s*AUCUN\s+(BLOC|FICHIER)\s*$/im.test(brut) && !/(BLOC\s+(FICHIER|EDITION)|FICHIER\s*:)/i.test(brut)) {
    return { ok: true, blocs: [], refused: [], reason: 'le modele annonce aucun fichier a toucher', format: 'aucun' };
  }
  const lignes = brut.split('\n');
  const blocs = [];
  const refused = [];
  let courant = null;
  let sous = null;   // 'ancien' | 'nouveau' quand on est dans une paire
  let format = 'aucun';

  const fermer = () => {
    if (!courant) return;
    const c = cheminSain(courant.chemin);
    if (!c.ok) { refused.push(c.raison); courant = null; sous = null; return; }
    if (courant.type === 'fichier') {
      let contenu = courant.lignes.join('\n');
      contenu = contenu.replace(/\s+$/, '') + '\n';
      if (contenu.length > MAX_CHARS) { refused.push(c.chemin + ' (trop gros)'); courant = null; return; }
      if (!contenu.trim()) { refused.push(c.chemin + ' (contenu vide)'); courant = null; return; }
      blocs.push({ type: 'fichier', chemin: c.chemin, contenu: contenu });
    } else {
      const ancien = courant.ancien.join('\n').replace(/\s+$/, '');
      const nouveau = courant.nouveau.join('\n').replace(/\s+$/, '');
      if (!ancien.trim()) { refused.push(c.chemin + ' (ANCIEN vide)'); courant = null; sous = null; return; }
      if (!nouveau.trim() && !courant.nouveauVouluVide) { refused.push(c.chemin + ' (NOUVEAU vide)'); courant = null; sous = null; return; }
      blocs.push({ type: 'edition', chemin: c.chemin, ancien: ancien, nouveau: nouveau });
    }
    courant = null; sous = null;
  };

  for (const ligne of lignes) {
    const dF = RE_DEBUT_FICHIER.exec(ligne);
    const dE = RE_DEBUT_EDITION.exec(ligne);
    if (dF || dE) {
      fermer();
      if (blocs.length + 1 > MAX_BLOCS) { refused.push('trop de blocs (max ' + MAX_BLOCS + ')'); break; }
      format = 'bloc';
      courant = dF
        ? { type: 'fichier', chemin: dF[1], lignes: [] }
        : { type: 'edition', chemin: dE[1], ancien: [], nouveau: [], sous: null };
      sous = null;
      continue;
    }
    if (RE_FIN.test(ligne)) { fermer(); continue; }
    if (courant && courant.type === 'edition') {
      if (RE_ANCIEN.test(ligne)) { sous = 'ancien'; continue; }
      if (RE_NOUVEAU.test(ligne)) { sous = 'nouveau'; courant.nouveauVouluVide = true; continue; }
      if (sous === 'ancien') { courant.ancien.push(ligne); continue; }
      if (sous === 'nouveau') { courant.nouveau.push(ligne); continue; }
      continue;   // texte avant ANCIEN : ignore, jamais applique
    }
    if (courant) { courant.lignes.push(ligne); continue; }
    // hors bloc : format historique sans marqueur de debut explicite
    const dL = RE_DEBUT_LEGACY.exec(ligne);
    if (dL) {
      format = format === 'bloc' ? format : 'legacy';
      courant = { type: 'fichier', chemin: dL[1], lignes: [] };
      sous = null;
      continue;
    }
  }
  fermer();

  if (!blocs.length) {
    return {
      ok: false, blocs: [], refused: refused, format: format,
      reason: refusRefuses(refused) || ('aucun bloc exploitable (' + String(brut).trim().length + ' caracteres recus)'),
    };
  }
  return { ok: true, blocs: blocs, refused: refused, format: format === 'aucun' ? 'bloc' : format, reason: '' };
}

function refusRefuses(refused) {
  return refused && refused.length ? ('blocs refuses : ' + refused.join(' ; ')) : '';
}

/** Vrai si la reponse ne contient que du bavardage (aucun bloc, aucun marqueur). */
function estBavardage(text) {
  const s = stripPreamble(text).trim();
  if (!s) return true;
  if (/(BLOC\s+(FICHIER|EDITION)|FICHIER\s*:)/i.test(s)) return false;
  if (/^\s*AUCUN\s+(BLOC|FICHIER)\s*$/im.test(s)) return false;
  return true;
}

module.exports = {
  askChoice, parseChoice, askField, parseField, consigneBloc, promptGuided,
  parseBlocs, stripPreamble, estBavardage, cheminSain, libelleDe,
};
