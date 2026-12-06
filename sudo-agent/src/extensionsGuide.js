/**
 * SUDO STUDIO - E3-2 : APPEL DES EXTENSIONS PAR LE PETIT MODELE, SANS JSON.
 *
 * Le petit modele ne produit jamais d'objet JSON d'appel d'outil. Le MOTEUR
 * conduit le dialogue en choix numerotes :
 *
 *   1. il propose les SERVEURS MCP pertinents (numeros) ;
 *   2. l'utilisateur (ou le modele) repond un numero -> le moteur liste les
 *      OUTILS du serveur, encore numerotes ;
 *   3. le moteur remplit les ARGUMENTS champ par champ d'apres le schema
 *      (inputSchema) de l'outil : chaque question dit le nom, le type, si le
 *      champ est obligatoire, et propose les valeurs possibles (enum) ;
 *   4. le moteur affiche le RECAPITULATIF (serveur, outil, arguments) AVANT
 *      l'execution, puis demande l'autorisation : 1 une fois / 2 cette session
 *      / 3 ce projet / 4 jamais ;
 *   5. il execute, journalise et rend le texte du resultat.
 *
 * Le grand profil, lui, garde les appels d'outils natifs (mcp_call) : ce module
 * n'est pas sur son chemin.
 *
 * Robustesse : un serveur en panne produit un message francais et laisse le
 * tour continuer ; l'etat du guide survit dans le dossier agent (reprise apres
 * redemarrage) ; tout est borne (6 champs, 3000 caracteres de resultat).
 *
 * ASCII only, stdlib only.
 */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

const mcpMod = require('./mcp');
const extMod = require('./extensions');
const permMod = require('./permissions');

const MAX_CHAMPS = 6;          // au-dela, on renvoie l'outil au grand profil
const MAX_RESULTAT = 3000;     // caracteres rendus au modele
const MAX_REPONSE = 400;       // une reponse utilisateur tient en une ligne

function agentDir(home) {
  const h = home || process.env.SUDO_STUDIO_HOME || (function () {
    try { return os.homedir(); } catch (_) { return process.cwd(); }
  })();
  return require('./stateDir').agentHome({ home: String(h) });
}

function etatsFile(home) { return path.join(agentDir(home), 'extensions_guide.json'); }

function lireEtats(home) {
  try { return JSON.parse(fs.readFileSync(etatsFile(home), 'utf8')) || {}; }
  catch (_) { return {}; }
}

function ecrireEtats(home, tous) {
  try {
    fs.mkdirSync(agentDir(home), { recursive: true });
    fs.writeFileSync(etatsFile(home), JSON.stringify(tous, null, 2));
  } catch (_) { /* jamais bloquant */ }
}

function chargerEtat(home, sessionId) {
  const tous = lireEtats(home);
  return tous[String(sessionId || 'session')] || null;
}

function sauverEtat(home, sessionId, etat) {
  const tous = lireEtats(home);
  const k = String(sessionId || 'session');
  if (etat) tous[k] = etat; else delete tous[k];
  ecrireEtats(home, tous);
  return etat;
}

// Le guide numerote est le chemin du PETIT modele (protocole "texte guide",
// voir data/model-profiles.json). Les profils standard/grand/externe gardent
// les appels d'outils natifs : le moteur ne doit pas leur voler le tour.
function profilCourant(home, opts) {
  const o = opts || {};
  if (o.profile) return String(o.profile);
  try {
    const ov = require('./modelProfiles').overrideFrom(agentDir(home));
    if (ov) return String(ov);
  } catch (_) { /* manifeste illisible : profil par defaut */ }
  return 'standard';
}

function guideActif(home, opts) {
  const o = opts || {};
  if (o.extensionsGuide === false) return false;
  if (o.extensionsGuide === true) return true;
  const p = profilCourant(home, o);
  return p === 'petit' || p === 'prudent';
}

function oublier(home, sessionId) { return sauverEtat(home, sessionId, null); }

function normTool(t) {
  if (typeof t === 'string') return { name: t, description: '' };
  return { name: String((t && t.name) || ''), description: String((t && t.description) || '') };
}

function uneLigne(s, n) {
  let t = String(s === undefined || s === null ? '' : s).replace(/\s+/g, ' ').trim();
  const cap = n || 120;
  if (t.length > cap) t = t.slice(0, cap - 1) + '.';
  return t;
}

function plier(s) {
  return String(s || '').toLowerCase()
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9_ -]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const STOP = ['le', 'la', 'les', 'un', 'une', 'des', 'de', 'du', 'ce', 'cette', 'sur', 'pour',
  'dans', 'avec', 'et', 'ou', 'en', 'au', 'aux', 'mon', 'ma', 'mes', 'the', 'a', 'je', 'tu',
  'peux', 'veux', 'fais', 'fait', 'utilise', 'cherche', 'trouve', 'stp'];

function termes(texte) {
  return plier(texte).split(' ').filter((t) => t && t.length > 2 && STOP.indexOf(t) === -1);
}

// ---------------------------------------------------------------------------
// 1. Inventaire des serveurs et de leurs outils exposes (sans demarrage)
// ---------------------------------------------------------------------------
function serveurs(home) {
  let cfgAll = {};
  try { cfgAll = mcpMod.loadConfig(home) || {}; } catch (_) { cfgAll = {}; }
  const out = [];
  for (const nom of Object.keys(cfgAll).sort()) {
    const cfg = cfgAll[nom];
    let actif = true;
    try { actif = mcpMod.isEnabled(cfg); } catch (_) { actif = true; }
    let outils = [];
    try { outils = mcpMod.exposedTools(home, nom) || []; } catch (_) { outils = []; }
    out.push({ nom, actif, distant: (function () { try { return mcpMod.isHttpCfg(cfg); } catch (_) { return false; } })(),
      description: uneLigne((cfg && cfg.description) || '', 90), outils });
  }
  return out;
}

/**
 * Serveurs/outils qui repondent a la demande, sans demarrer un seul processus.
 * Le score vient des noms d'outils exposes (mcp_tools.json, rempli au dernier
 * branchement) et du nom du serveur.
 */
function pertinence(home, prompt) {
  const ts = termes(prompt);
  if (!ts.length) return [];
  const out = [];
  for (const s of serveurs(home)) {
    if (!s.actif) continue;
    const motsServeur = termes(s.nom + ' ' + s.description);
    let scoreServeur = 0;
    for (const t of ts) if (motsServeur.indexOf(t) !== -1) scoreServeur += 2;
    for (const brut of s.outils) {
      const o = normTool(brut);
      const mots = termes(o.name || '').concat(termes(o.description || ''));
      let score = scoreServeur;
      for (const t of ts) if (mots.indexOf(t) !== -1) score += 3;
      if (score > 0) out.push({ serveur: s.nom, outil: o.name || '', description: uneLigne(o.description || '', 100), score });
    }
    if (!s.outils.length && scoreServeur > 0) {
      out.push({ serveur: s.nom, outil: '', description: s.description, score: scoreServeur });
    }
  }
  out.sort((a, b) => b.score - a.score);
  return out.slice(0, 8);
}

// ---------------------------------------------------------------------------
// 2. Texte des etapes (toujours numerote, jamais du JSON)
// ---------------------------------------------------------------------------
function texteServeurs(items) {
  const lignes = ['Extensions MCP disponibles :'];
  items.forEach((it, i) => {
    lignes.push((i + 1) + '. MCP ' + it.nom + (it.distant ? ' (distant)' : ' (local)') +
      (it.outils.length ? ' - outils connus : ' + it.outils.slice(0, 6).map((o) => normTool(o).name).join(', ') : '') +
      (it.description ? ' - ' + it.description : ''));
  });
  lignes.push('', 'Reponds par le numero du serveur a utiliser (ou 0 pour annuler).');
  return lignes.join('\n');
}

function texteOutils(serveur, outils) {
  const lignes = ['Outils de MCP ' + serveur + ' :'];
  outils.forEach((brut, i) => {
    const o = normTool(brut);
    lignes.push((i + 1) + '. ' + o.name + ' - ' + uneLigne(o.description || 'sans description', 110));
  });
  lignes.push('', 'Reponds par le numero de l outil (ou 0 pour annuler).');
  return lignes.join('\n');
}

function typeDe(p) {
  const t = p && p.type ? p.type : 'string';
  if (Array.isArray(t)) return t[0] || 'string';
  return t;
}

/** Champs interrogeables d'un outil, dans l'ordre du schema. */
function champsDe(outil) {
  const sch = (outil && outil.inputSchema) || {};
  const props = (sch && sch.properties) || {};
  const requis = Array.isArray(sch && sch.required) ? sch.required : [];
  const noms = Object.keys(props);
  const ordre = noms.sort((a, b) => {
    const ra = requis.indexOf(a) !== -1 ? 0 : 1;
    const rb = requis.indexOf(b) !== -1 ? 0 : 1;
    if (ra !== rb) return ra - rb;
    return noms.indexOf(a) - noms.indexOf(b);
  });
  return ordre.slice(0, MAX_CHAMPS).map((nom) => {
    const p = props[nom] || {};
    const t = typeDe(p);
    return {
      nom, type: t, requis: requis.indexOf(nom) !== -1,
      description: uneLigne(p.description || '', 120),
      enum: Array.isArray(p['enum']) ? p['enum'].map(String) : null,
      defaut: p['default'] === undefined ? null : p['default'],
    };
  });
}

function questionChamp(ch, index, total) {
  const lignes = ['Champ ' + (index + 1) + '/' + total + ' : ' + ch.nom +
    ' (' + ch.type + (ch.requis ? ', obligatoire' : ', facultatif') + ').'];
  if (ch.description) lignes.push(ch.description);
  if (ch.enum && ch.enum.length) {
    lignes.push('Valeurs possibles :');
    ch.enum.forEach((v, i) => lignes.push('  ' + (i + 1) + '. ' + uneLigne(v, 60)));
    lignes.push('Reponds par le numero, ou tape une autre valeur.');
  } else if (ch.defaut !== null) {
    lignes.push('Valeur par defaut : ' + uneLigne(String(ch.defaut), 40) + ' (reponds - pour la garder).');
  }
  return lignes.join('\n');
}

function convertir(ch, brut) {
  const v = String(brut === undefined || brut === null ? '' : brut).trim().slice(0, MAX_REPONSE);
  if (!v || v === '-') return { ok: true, valeur: ch.defaut !== null ? ch.defaut : undefined };
  if (ch.enum && ch.enum.length) {
    if (/^\d+$/.test(v)) {
      const i = Number(v) - 1;
      if (i >= 0 && i < ch.enum.length) return { ok: true, valeur: ch.enum[i] };
    }
    if (ch.enum.indexOf(v) !== -1) return { ok: true, valeur: v };
    return { ok: false, error: 'valeur hors liste pour ' + ch.nom + ' (1 a ' + ch.enum.length + ').' };
  }
  if (ch.type === 'integer' || ch.type === 'number') {
    const n = Number(v.replace(',', '.'));
    if (!isFinite(n)) return { ok: false, error: ch.nom + ' doit etre un nombre.' };
    return { ok: true, valeur: ch.type === 'integer' ? Math.trunc(n) : n };
  }
  if (ch.type === 'boolean') {
    const t = plier(v);
    if (['oui', 'o', '1', 'true', 'vrai', 'yes'].indexOf(t) !== -1) return { ok: true, valeur: true };
    if (['non', 'n', '0', 'false', 'faux', 'no'].indexOf(t) !== -1) return { ok: true, valeur: false };
    return { ok: false, error: ch.nom + ' doit etre oui ou non.' };
  }
  if (ch.type === 'array') {
    return { ok: true, valeur: v.split(',').map((x) => x.trim()).filter(Boolean) };
  }
  if (ch.type === 'object') {
    try { return { ok: true, valeur: JSON.parse(v) }; }
    catch (_) { return { ok: false, error: ch.nom + ' attend un objet simple (cle=valeur separe par des points-virgules).' }; }
  }
  return { ok: true, valeur: v };
}

// ---------------------------------------------------------------------------
// 3. Recapitulatif et autorisation
// ---------------------------------------------------------------------------
function resumeAppel(etat) {
  const args = etat.args || {};
  const cles = Object.keys(args);
  const a = cles.length ? cles.map((k) => k + '=' + uneLigne(String(args[k]), 60)).join(', ') : '(aucun argument)';
  return 'Serveur : ' + etat.serveur + '\nOutil : ' + etat.outil + '\nArguments : ' + a;
}

function texteAutorisation(etat, home) {
  const deja = home ? porteeServeur(home, etat.serveur) : null;
  if (deja) {
    return resumeAppel(etat) + '\n\nAutorisation : deja accordee pour ce serveur (' +
      (deja === 'project' ? 'ce projet' : 'cette session') + ').';
  }
  return resumeAppel(etat) + '\n\nAutoriser cet appel ?\n' +
    '1. une fois\n2. cette session\n3. ce projet\n4. jamais\n\nReponds par 1, 2, 3 ou 4.';
}

const REPONSES = { '1': 'once', '2': 'session', '3': 'project', '4': 'jamais' };

// Jeux de regles de session (en memoire, par session) et refus "jamais" (disque).
const sessionRules = new Map();

function refusFile(home) { return path.join(agentDir(home), 'mcp_refus.json'); }
function lireRefus(home) {
  try { return JSON.parse(fs.readFileSync(refusFile(home), 'utf8')) || {}; } catch (_) { return {}; }
}
function ecrireRefus(home, d) {
  try {
    fs.mkdirSync(agentDir(home), { recursive: true });
    fs.writeFileSync(refusFile(home), JSON.stringify(d, null, 2));
  } catch (_) { /* jamais bloquant */ }
}
function estRefuse(home, serveur) {
  const d = lireRefus(home);
  return d && d[serveur] === 'jamais';
}
function refuser(home, serveur) {
  const d = lireRefus(home);
  d[serveur] = 'jamais';
  ecrireRefus(home, d);
}

// ---------------------------------------------------------------------------
// Autorisations PAR SERVEUR : une fois / cette session / ce projet / jamais.
// Le fichier est la source de verite (survit au redemarrage) ; il ne contient
// que des noms de serveurs et une portee, jamais un argument ni un secret.
// ---------------------------------------------------------------------------
function autorisationsFile(home) { return path.join(agentDir(home), 'mcp_autorisations.json'); }
function lireAutorisations(home) {
  try { return JSON.parse(fs.readFileSync(autorisationsFile(home), 'utf8')) || {}; } catch (_) { return {}; }
}
function autoriserServeur(home, serveur, portee) {
  const d = lireAutorisations(home);
  d[serveur] = { portee, at: new Date().toISOString() };
  try {
    fs.mkdirSync(agentDir(home), { recursive: true });
    fs.writeFileSync(autorisationsFile(home), JSON.stringify(d, null, 2));
  } catch (_) { /* jamais bloquant */ }
  return d[serveur];
}
function porteeServeur(home, serveur) {
  const d = lireAutorisations(home);
  const e = d[serveur];
  return e && e.portee ? e.portee : null; // 'session' | 'project' | null
}

function reglesSession(sessionId) {
  const k = String(sessionId || 'session');
  if (!sessionRules.has(k)) sessionRules.set(k, new Set());
  return sessionRules.get(k);
}

// ---------------------------------------------------------------------------
// 4. Etat du guide + machine a etapes
// ---------------------------------------------------------------------------
const PHASES = ['serveurs', 'outils', 'champs', 'recap', 'autorisation'];

/**
 * Demarre un guide pour une demande, si une extension y repond.
 * Retourne { demarre:false } quand rien ne correspond (l'agent continue
 * normalement, sans jamais bloquer).
 */
function demarrer(home, opts) {
  const o = opts || {};
  const sessionId = String(o.sessionId || 'session');
  const trouves = pertinence(home, o.prompt || '');
  if (!trouves.length) return { demarre: false, reason: 'aucune extension MCP ne correspond a la demande.' };
  const parServeur = [];
  for (const t of trouves) {
    if (!parServeur.some((x) => x.nom === t.serveur)) {
      const s = serveurs(home).find((x) => x.nom === t.serveur) || { nom: t.serveur, outils: [] };
      parServeur.push({ nom: t.serveur, distant: !!s.distant, description: s.description || '', outils: s.outils || [] });
    }
  }
  const etat = {
    sessionId, phase: 'serveurs', serveur: '', outil: '', outils: [], champs: [], index: [],
    args: {}, iChamp: 0, demande: uneLigne(o.prompt || '', 200), propositions: parServeur,
    depuis: new Date().toISOString(),
    pertinents: trouves.map((t) => ({ serveur: t.serveur, outil: t.outil, score: t.score })),
  };
  sauverEtat(home, sessionId, etat);
  return { demarre: true, etat, texte: texteServeurs(parServeur) };
}

function numeroOuZero(texte) {
  const m = String(texte || '').trim().match(/^(\d{1,2})\s*[.)]?$/);
  if (!m) return null;
  return Number(m[1]);
}

function ouiNon(texte) {
  const t = plier(texte);
  if (['oui', 'o', 'ok', '1', 'yes', 'y', 'vas y', 'vas-y'].indexOf(t) !== -1) return true;
  if (['non', 'n', '0', 'no', 'annule', 'stop'].indexOf(t) !== -1) return false;
  return null;
}

/**
 * Fait avancer le guide avec la reponse de l'utilisateur.
 * Retourne { ok, texte, termine?, execute?, resultat?, etat? } ; jamais d'exception.
 */
async function repondre(home, root, etat, texte, opts) {
  const o = opts || {};
  const log = o.log || null;
  const jr = (m, meta) => { if (log) { try { log.info('extensions', Object.assign({ msg: m }, meta || {}), o.corr); } catch (_) {} } };
  if (!etat || !etat.phase) return { ok: false, texte: 'Aucun guide MCP en cours.' };
  const sessionId = etat.sessionId;

  if (etat.phase === 'serveurs') {
    const n = numeroOuZero(texte);
    if (n === null) return { ok: false, texte: 'Reponds par un numero de serveur (voir la liste).', etat };
    if (n === 0) { oublier(home, sessionId); return { ok: true, texte: 'Appel MCP annule.', termine: true, etat: null }; }
    const choix = (etat.propositions || [])[n - 1];
    if (!choix) return { ok: false, texte: 'Numero inconnu : 1 a ' + (etat.propositions || []).length + '.', etat };
    if (estRefuse(home, choix.nom)) {
      oublier(home, sessionId);
      return { ok: true, termine: true, etat: null,
        texte: 'Serveur MCP ' + choix.nom + ' refuse definitivement (choix "jamais"). ' +
          'Pour le reautoriser : Agent Extensions > MCP.' };
    }
    // Branchement REEL : on demarre le serveur et on liste ses outils.
    let outils = [];
    try {
      outils = await mcpMod.listTools(home, choix.nom, (m) => jr(m, { serveur: choix.nom }));
    } catch (e) {
      const code = (e && e.code) || 'mcp_error';
      const msg = (e && (e.french || e.message)) || String(e);
      oublier(home, sessionId);
      jr('branchement impossible', { serveur: choix.nom, code });
      return { ok: true, termine: true, etat: null, panne: true,
        texte: 'Le serveur MCP ' + choix.nom + ' n a pas repondu (' + uneLigne(msg, 200) + '). ' +
          'Le travail continue sans lui ; verifiez Agent Extensions > MCP.' };
    }
    if (!outils.length) {
      oublier(home, sessionId);
      return { ok: true, termine: true, etat: null,
        texte: 'Le serveur MCP ' + choix.nom + ' est branche mais ne declare aucun outil.' };
    }
    etat.serveur = choix.nom;
    etat.outils = outils;
    etat.phase = 'outils';
    sauverEtat(home, sessionId, etat);
    jr('serveurs listes', { serveur: choix.nom, outils: outils.length });
    return { ok: true, texte: texteOutils(choix.nom, outils), etat };
  }

  if (etat.phase === 'outils') {
    const n = numeroOuZero(texte);
    if (n === null) return { ok: false, texte: 'Reponds par un numero d outil (voir la liste).', etat };
    if (n === 0) { oublier(home, sessionId); return { ok: true, texte: 'Appel MCP annule.', termine: true, etat: null }; }
    const brutOutil = (etat.outils || [])[n - 1];
    if (!brutOutil) return { ok: false, texte: 'Numero inconnu : 1 a ' + (etat.outils || []).length + '.', etat };
    const outil = (brutOutil && brutOutil.inputSchema) ? brutOutil : normTool(brutOutil);
    etat.outil = outil.name;
    etat.champs = champsDe(outil);
    etat.index = 0;
    etat.args = {};
    if (!etat.champs.length) {
      if (porteeServeur(home, etat.serveur)) return executer(home, root, etat, { portee: porteeServeur(home, etat.serveur), log, corr: o.corr, sessionId });
      etat.phase = 'autorisation';
      sauverEtat(home, sessionId, etat);
      return { ok: true, texte: texteAutorisation(etat, home), etat };
    }
    etat.phase = 'champs';
    sauverEtat(home, sessionId, etat);
    return { ok: true, texte: questionChamp(etat.champs[0], 0, etat.champs.length), etat };
  }

  if (etat.phase === 'champs') {
    // Sortie de secours : on peut toujours annuler un guide ouvert.
    const t = plier(texte);
    if (['annule', 'annuler', 'stop', 'abandonne', 'laisse tomber'].indexOf(t) !== -1) {
      oublier(home, sessionId);
      return { ok: true, texte: 'Appel MCP annule.', termine: true, etat: null };
    }
    const ch = etat.champs[etat.index];
    if (!ch) { etat.phase = 'autorisation'; sauverEtat(home, sessionId, etat); return { ok: true, texte: texteAutorisation(etat), etat }; }
    const conv = convertir(ch, texte);
    if (!conv.ok) return { ok: false, texte: conv.error, etat };
    if (conv.valeur !== undefined) etat.args[ch.nom] = conv.valeur;
    else if (ch.requis) return { ok: false, texte: ch.nom + ' est obligatoire : donne une valeur.', etat };
    etat.index += 1;
    if (etat.index < etat.champs.length) {
      sauverEtat(home, sessionId, etat);
      return { ok: true, texte: questionChamp(etat.champs[etat.index], etat.index, etat.champs.length), etat };
    }
    const deja = porteeServeur(home, etat.serveur);
    if (deja) return executer(home, root, etat, { portee: deja, log, corr: o.corr, sessionId });
    etat.phase = 'autorisation';
    sauverEtat(home, sessionId, etat);
    return { ok: true, texte: texteAutorisation(etat, home), etat };
  }

  if (etat.phase === 'recap') {
    const d = ouiNon(texte);
    if (d === null) return { ok: false, texte: texteAutorisation(etat), etat };
    if (!d) { oublier(home, sessionId); return { ok: true, texte: 'Appel MCP annule.', termine: true, etat: null }; }
    etat.phase = 'autorisation';
    sauverEtat(home, sessionId, etat);
    return { ok: true, texte: texteAutorisation(etat), etat };
  }

  if (etat.phase === 'autorisation') {
    const n = numeroOuZero(texte);
    if (n === null || n < 1 || n > 4) {
      return { ok: false, texte: 'Reponds 1 (une fois), 2 (cette session), 3 (ce projet) ou 4 (jamais).', etat };
    }
    const portee = REPONSES[String(n)];
    if (portee === 'jamais') {
      refuser(home, etat.serveur);
      oublier(home, sessionId);
      jr('appel refuse definitivement', { serveur: etat.serveur, outil: etat.outil });
      return { ok: true, termine: true, etat: null,
        texte: 'Appel MCP ' + etat.serveur + '/' + etat.outil + ' refuse (choix "jamais"). ' +
          'Ce serveur ne sera plus propose ; Agent Extensions > MCP pour revenir en arriere.' };
    }
    // Regle SERVEUR (le fichier survit au redemarrage) + regle exacte pour
    // l'appel en cours, au format attendu par le moteur de permissions.
    autoriserServeur(home, etat.serveur, portee);
    const motif = { kind: 'mcptool', text: (etat.serveur + '/' + etat.outil).slice(0, 300) };
    if (portee === 'session') {
      reglesSession(sessionId).add(permMod.ruleKey('mcp', motif));
      jr('regle de session ajoutee', { serveur: etat.serveur });
    }
    if (portee === 'project') {
      try { permMod.saveProjectRule(home, root, 'mcp', motif); } catch (_) {}
      jr('regle de projet ajoutee', { serveur: etat.serveur });
    }
    const res = await executer(home, root, etat, { portee, log: log, corr: o.corr, sessionId });
    oublier(home, sessionId);
    return res;
  }

  oublier(home, sessionId);
  return { ok: false, texte: 'Etat de guide inconnu : recommence la demande.' };
}

/** Execute l'appel prepare (permissions + audit + journal par serveur). */
async function executer(home, root, etat, opts) {
  const o = opts || {};
  const log = o.log || null;
  const jr = (m, meta) => { if (log) { try { log.info('mcp', Object.assign({ msg: m }, meta || {}), o.corr); } catch (_) {} } };
  jr('appel prepare', { serveur: etat.serveur, outil: etat.outil, args: Object.keys(etat.args || {}) });
  const ctx = { home, sessionId: o.sessionId || etat.sessionId, log, corr: o.corr,
    sessionRules: reglesSession(etat.sessionId) };
  const r = await extMod.callMcp(ctx, etat.serveur, etat.outil, etat.args || {},
    { preApproved: true, log, corr: o.corr });
  if (!r.ok) {
    jr('appel echoue', { serveur: etat.serveur, outil: etat.outil, code: r.code });
    return { ok: true, termine: true, etat: null, panne: true,
      texte: 'L appel MCP a echoue : ' + uneLigne(r.error || 'erreur inconnue', 240) +
        '\nLe travail continue sans cet outil.' };
  }
  const texte = String(r.text || '').slice(0, MAX_RESULTAT);
  jr('appel reussi', { serveur: etat.serveur, outil: etat.outil, ms: r.ms || 0, chars: texte.length });
  return { ok: true, termine: true, etat: null, execute: true,
    resultat: { serveur: etat.serveur, outil: etat.outil, args: etat.args || {}, ms: r.ms || 0, text: texte },
    texte: 'Resultat de MCP ' + etat.serveur + '/' + etat.outil + ' (' + (r.ms || 0) + ' ms) :\n' +
      (texte || '(vide)') };
}

/** Une reponse "oui"/"non" ou un numero suffit-elle ? (pour le routeur) */
function estReponseCourte(texte) {
  const t = String(texte || '').trim();
  if (t.length > 40) return false;
  return numeroOuZero(t) !== null || ouiNon(t) !== null;
}

module.exports = {
  serveurs, pertinence, demarrer, repondre, executer, resumeAppel,
  texteServeurs, texteOutils, texteAutorisation, questionChamp,
  champsDe, convertir, estReponseCourte, chargerEtat, sauverEtat, oublier,
  etatsFile, reglesSession, estRefuse, refuser, MAX_CHAMPS, MAX_RESULTAT,
  autoriserServeur, porteeServeur, autorisationsFile, lireAutorisations, refusFile,
  profilCourant, guideActif,
};
