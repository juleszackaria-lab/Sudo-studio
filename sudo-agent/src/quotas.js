'use strict';
/**
 * E4-5 : QUOTAS DE SESSION, LUS DANS UN FICHIER DE DONNEES.
 *
 * L'administrateur regle la session dans un fichier JSON (aucune valeur n'est
 * codee en dur ailleurs) :
 *   sudo-agent/data/quotas.json          <- fichier par defaut, modifiable
 *   SUDO_AGENT_QUOTAS_FILE=<chemin>      <- surcharge par l'administrateur
 *
 * Quatre quotas :
 *   duree_max_commande_ms   duree maximale d'UNE commande
 *   duree_max_session_ms    duree maximale de la session
 *   octets_ecrits_session   octets ecrits par la session
 *   processus_enfants       processus enfants simultanes
 *
 * Depassement = ARRET : la session passe en statut 'aborted', avec un motif
 * NOMME et la valeur atteinte (jamais un simple "trop long"). Tous les
 * processus de la session sont tues (les abonnes d'arret sont appeles : bash,
 * exec_start, etc.). Aucune erreur silencieuse : le motif et la valeur sont
 * rendus a l'appelant et ecrits dans le journal par l'appelant.
 *
 * Une valeur absente ou invalide retombe sur le defaut et l'ecart est ANNONCE
 * dans `avertissements` (on ne fait pas semblant d'avoir applique un reglage).
 *
 * Stdlib pure (fs, path), aucun reseau, ASCII only.
 */

const fs = require('fs');
const path = require('path');

const FICHIER_DEFAUT = path.join(__dirname, '..', 'data', 'quotas.json');

const DEFAUTS = {
  duree_max_commande_ms: 120000,
  duree_max_session_ms: 1800000,
  octets_ecrits_session: 67108864, // 64 Mo
  processus_enfants: 6,
};

const CLES = Object.keys(DEFAUTS);
const MOTIFS = {
  duree_max_commande_ms: 'duree_max_commande',
  duree_max_session_ms: 'duree_max_session',
  octets_ecrits_session: 'octets_ecrits_session',
  processus_enfants: 'processus_enfants',
};

let session = null;

/** Chemin du fichier de reglage : surcharge administrateur sinon defaut. */
function cheminFichier(opt) {
  const o = opt || {};
  const env = process.env.SUDO_AGENT_QUOTAS_FILE;
  if (o.fichier) return path.resolve(String(o.fichier));
  if (env && String(env).trim()) return path.resolve(String(env).trim());
  return FICHIER_DEFAUT;
}

/**
 * Lit le fichier de quotas. -> { ok, source, quotas, avertissements, existe }
 * Un fichier absent n'est pas une erreur : les defauts s'appliquent et c'est dit.
 */
function charger(opt) {
  const f = cheminFichier(opt);
  const avertissements = [];
  const quotas = Object.assign({}, DEFAUTS);
  let existe = false;
  let brut = null;
  try {
    brute: {
      const txt = fs.readFileSync(f, 'utf8');
      existe = true;
      brut = JSON.parse(txt);
    }
  } catch (e) {
    if (existe) avertissements.push('fichier de quotas illisible (' + f + ') : ' +
      String((e && e.message) || e).slice(0, 120) + ' -> defauts appliques');
    else avertissements.push('aucun fichier de quotas (' + f + ') -> defauts appliques');
    return { ok: true, source: f, quotas: quotas, avertissements: avertissements, existe: false };
  }
  const source = brut && typeof brut === 'object' ? (brut.quotas && typeof brut.quotas === 'object' ? brut.quotas : brut) : {};
  for (const k of CLES) {
    if (source[k] === undefined) continue;
    const v = Number(source[k]);
    if (!Number.isFinite(v) || v <= 0) {
      avertissements.push('quota "' + k + '" invalide (' + JSON.stringify(source[k]) +
        ') -> defaut ' + DEFAUTS[k]);
      continue;
    }
    quotas[k] = Math.floor(v);
  }
  for (const k of Object.keys(source)) {
    if (CLES.indexOf(k) !== -1 || k.charAt(0) === '_' || k === 'version') continue;
    avertissements.push('cle inconnue ignoree : ' + k);
  }
  return { ok: true, source: f, quotas: quotas, avertissements: avertissements, existe: true };
}

/**
 * Ouvre une session de quotas.
 * opt : { root, fichier, valeurs (objet, pour les tests) }
 */
function ouvrir(opt) {
  const o = opt || {};
  const c = o.valeurs ? { ok: true, source: '(valeurs injectees)', quotas: Object.assign({}, DEFAUTS, o.valeurs), avertissements: [] }
    : charger(o);
  session = {
    id: 'q' + Date.now().toString(36),
    root: o.root ? path.resolve(String(o.root)) : process.cwd(),
    fichier: c.source,
    quotas: c.quotas,
    avertissements: c.avertissements,
    statut: 'ouverte',
    motif: null, valeurAtteinte: null, limite: null, at: null,
    t0: Date.now(),
    octets: 0,
    processus: 0,
    processusMax: 0,
    commandes: 0,
    abonnes: [],
  };
  return session;
}

function courante() { return session; }
function fermer() { const s = session; session = null; return s; }

/** Abonne une fonction appelee a l'arret (elle doit tuer les processus). */
function abonnerArret(fn) {
  if (!session || typeof fn !== 'function') return false;
  if (session.abonnes.indexOf(fn) === -1) session.abonnes.push(fn);
  return true;
}

/** Arret de la session : motif nomme + valeur atteinte, puis mise a mort. */
function arret(motif, valeur, limite) {
  if (!session) return { ok: true, inactif: true };
  if (session.statut !== 'aborted') {
    session.statut = 'aborted';
    session.motif = motif;
    session.valeurAtteinte = valeur;
    session.limite = limite;
    session.at = new Date().toISOString();
  }
  for (const fn of session.abonnes) { try { fn(motif); } catch (_) {} }
  return { ok: false, code: 'quota', aborted: true,
    error: messageArret(session), motif: session.motif,
    valeurAtteinte: session.valeurAtteinte, limite: session.limite };
}

function messageArret(s) {
  return 'quota de session depasse : ' + s.motif + ' (valeur atteinte ' + s.valeurAtteinte +
    ', limite ' + s.limite + ') - arret de tout l arbre.';
}

/** Refus immediat si la session est deja arretee. */
function verifier() {
  if (!session) return { ok: true, inactif: true };
  if (session.statut === 'aborted') return { ok: false, code: 'quota', aborted: true, error: messageArret(session) };
  return { ok: true };
}

/** Avant une commande : duree de session + duree de la commande. */
function avantCommande(timeoutDemande) {
  const v = verifier();
  if (!v.ok) return v;
  if (!session) return { ok: true, timeoutMs: Math.max(1000, Number(timeoutDemande) || DEFAUTS.duree_max_commande_ms) };
  const ecoule = Date.now() - session.t0;
  if (ecoule > session.quotas.duree_max_session_ms) {
    return arret(MOTIFS.duree_max_session_ms, ecoule, session.quotas.duree_max_session_ms);
  }
  const demande = Math.max(1000, Number(timeoutDemande) || session.quotas.duree_max_commande_ms);
  const timeoutMs = Math.min(demande, session.quotas.duree_max_commande_ms);
  return { ok: true, timeoutMs: timeoutMs, borne: timeoutMs !== demande,
    limite: session.quotas.duree_max_commande_ms, ecoule: ecoule };
}

/** Apres une commande : verifie la duree reelle et la duree de session. */
function apresCommande(ms) {
  if (!session) return { ok: true, inactif: true };
  const duree = Number(ms) || 0;
  if (duree > session.quotas.duree_max_commande_ms) {
    return arret(MOTIFS.duree_max_commande_ms, duree, session.quotas.duree_max_commande_ms);
  }
  session.commandes += 1;
  const ecoule = Date.now() - session.t0;
  if (ecoule > session.quotas.duree_max_session_ms) {
    return arret(MOTIFS.duree_max_session_ms, ecoule, session.quotas.duree_max_session_ms);
  }
  return { ok: true, ecoule: ecoule };
}

/** Avant une ecriture : octets ecrits par la session. */
function avantEcriture(octets) {
  const v = verifier();
  if (!v.ok) return v;
  const n = Math.max(0, Number(octets) || 0);
  if (!session) return { ok: true, octets: n, total: n };
  if (session.octets + n > session.quotas.octets_ecrits_session) {
    return arret(MOTIFS.octets_ecrits_session, session.octets + n, session.quotas.octets_ecrits_session);
  }
  return { ok: true, octets: n, total: session.octets + n };
}

/** Confirme une ecriture (apres succes). */
function noterEcriture(octets) {
  const v = avantEcriture(octets);
  if (!v.ok) return v;
  if (session) session.octets += Math.max(0, Number(octets) || 0);
  return { ok: true, total: session ? session.octets : 0 };
}

/** Avant un processus enfant : nombre simultane. */
function avantProcessus() {
  const v = verifier();
  if (!v.ok) return v;
  if (!session) return { ok: true, processus: 0 };
  if (session.processus + 1 > session.quotas.processus_enfants) {
    return arret(MOTIFS.processus_enfants, session.processus + 1, session.quotas.processus_enfants);
  }
  return { ok: true, processus: session.processus + 1 };
}

/** Un processus enfant a demarre. */
function noterProcessus() {
  if (!session) return { ok: true };
  session.processus += 1;
  if (session.processus > session.processusMax) session.processusMax = session.processus;
  return { ok: true, processus: session.processus };
}

/** Un processus enfant est termine. */
function libererProcessus() {
  if (!session) return { ok: true };
  session.processus = Math.max(0, session.processus - 1);
  return { ok: true, processus: session.processus };
}

/** Etat lisible (journal, panneau, bilan). Jamais d'invention. */
function etat() {
  if (!session) return { active: false, statut: 'inactive', quotas: Object.assign({}, DEFAUTS) };
  return {
    active: true, id: session.id, statut: session.statut, motif: session.motif,
    valeurAtteinte: session.valeurAtteinte, limite: session.limite, at: session.at,
    ms: Date.now() - session.t0, octets: session.octets, processus: session.processus,
    processusMax: session.processusMax, commandes: session.commandes,
    quotas: session.quotas, avertissements: session.avertissements,
  };
}

module.exports = {
  DEFAUTS, CLES, MOTIFS, FICHIER_DEFAUT,
  charger, cheminFichier, ouvrir, fermer, courante, abonnerArret,
  verifier, avantCommande, apresCommande, avantEcriture, noterEcriture,
  avantProcessus, noterProcessus, libererProcessus,
  arret, messageArret, etat,
};
