/**
 * SUDO STUDIO - E4-8 : ce que l'undo peut annuler, ce qu'il ne peut pas.
 *
 * Un appel MCP peut ecrire n'importe ou : dans le projet, mais aussi dans une
 * base distante, un depot, une boite mail, un service externe. Le moteur doit
 * donc, AVANT d'executer :
 *   1. photographier les fichiers du projet (l'instantane E4-4 / P25-d que
 *      /undo sait restaurer), pour que l'undo couvre ce que l'outil MCP ecrit ;
 *   2. dire NOIR SUR BLANC, dans la demande d'approbation, ce qui est annulable
 *      et ce qui ne l'est pas (NON ANNULABLE : effet hors projet).
 *
 * Aucune decision n'est laissee au modele : la classification est deterministe
 * (nom de l'outil, annotations declarees par le serveur, arguments). En cas de
 * doute, l'outil est classe ECRIVANT et son effet hors projet : on annonce le
 * pire, jamais le meilleur (jamais de faux succes).
 *
 * ASCII only, stdlib pure.
 */
'use strict';

const path = require('path');

// Verbes qui trahissent une ecriture (FR + EN), testes en prefixe du nom.
const ECRIT = [
  'write', 'create', 'update', 'delete', 'remove', 'insert', 'upsert', 'put', 'post',
  'patch', 'upload', 'move', 'copy', 'rename', 'exec', 'execute', 'run', 'deploy',
  'publish', 'push', 'send', 'set', 'add', 'edit', 'replace', 'mkdir', 'rm', 'chmod',
  'commit', 'apply', 'save', 'store', 'append', 'truncate', 'reset', 'drop', 'grant',
  'ecrire', 'ecris', 'creer', 'cree', 'modifier', 'modifie', 'supprimer', 'supprime',
  'effacer', 'efface', 'ajouter', 'ajoute', 'envoyer', 'envoie', 'publier', 'pousse',
  'executer', 'execute', 'lancer', 'lance', 'deplacer', 'copier', 'renommer', 'renomme',
  'televerser', 'appliquer', 'applique', 'valider', 'sauver', 'sauvegarde', 'enregistrer',
  'mettre_a_jour', 'inserer',
];

// Verbes qui trahissent une lecture seule.
const LECTURE = [
  'get', 'list', 'read', 'search', 'find', 'describe', 'query', 'view', 'status', 'info',
  'fetch', 'ping', 'health', 'whoami', 'version', 'count', 'export', 'inspect', 'show',
  'lookup', 'resolve', 'preview', 'check', 'test', 'diff', 'log',
  'lire', 'lis', 'lister', 'liste', 'chercher', 'cherche', 'trouver', 'trouve', 'voir',
  'obtenir', 'obtiens', 'decrire', 'verifier', 'verifie', 'compter', 'compter', 'inspecter',
  'exporter', 'apercu', 'resume', 'etat', 'sante',
];

const MAX_CHEMINS = 6;

function mots(nom) {
  return String(nom || '')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

function commencePar(liste, ms) {
  const premier = ms[0] || '';
  const deux = ms.length > 1 ? premier + '_' + ms[1] : '';
  return liste.some((v) => premier === v || deux === v || premier.startsWith(v + '_')
    || (v.length > 3 && premier.startsWith(v)));
}

/** Un chemin est-il dans le projet ? */
function dansProjet(chemin, root) {
  if (!chemin || !root) return false;
  const abs = path.resolve(String(root), String(chemin));
  const rel = path.relative(path.resolve(String(root)), abs);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function absolu(texte) {
  return /^([A-Za-z]:[\\/]|\/|\\\\)/.test(String(texte || ''));
}

function url(texte) {
  return /^[a-z][a-z0-9+.-]*:\/\//i.test(String(texte || ''));
}

/** Parcourt les arguments a la recherche de chemins et d'URL. */
function analysesArgs(args, root, acc) {
  const a = acc || { dedans: [], dehors: [], urls: [] };
  if (args === null || args === undefined) return a;
  if (typeof args === 'string') {
    const s = String(args).trim();
    if (!s || s.length > 500) return a;
    if (url(s)) { if (a.urls.length < MAX_CHEMINS) a.urls.push(s.slice(0, 120)); return a; }
    if (absolu(s) || /[\\/]/.test(s)) {
      if (dansProjet(s, root)) { if (a.dedans.length < MAX_CHEMINS) a.dedans.push(s.slice(0, 160)); }
      else if (a.dehors.length < MAX_CHEMINS) a.dehors.push(s.slice(0, 160));
    }
    return a;
  }
  if (Array.isArray(args)) {
    for (const x of args.slice(0, 20)) analysesArgs(x, root, a);
    return a;
  }
  if (typeof args === 'object') {
    for (const k of Object.keys(args).slice(0, 30)) analysesArgs(args[k], root, a);
  }
  return a;
}

/**
 * Classe un appel MCP.
 * -> { ecrit, portee: 'lecture'|'projet'|'hors-projet'|'mixte',
 *      annulable: 'aucune'|'oui'|'partiel'|'non', horsProjet: [], raisons: [] }
 */
function classer(appel) {
  const o = appel || {};
  const nom = String(o.tool || '');
  const ms = mots(nom);
  const ann = o.annotations || {};
  const a = analysesArgs(o.args || {}, o.root, null);
  const raisons = [];
  let ecrit;
  if (ann.readOnlyHint === true) { ecrit = false; raisons.push('le serveur declare cette lecture seule (readOnlyHint)'); }
  else if (ann.readOnlyHint === false || ann.destructiveHint === true || ann.idempotentHint === false) {
    ecrit = true;
    if (ann.destructiveHint === true) raisons.push('le serveur declare cet outil destructeur (destructiveHint)');
    else raisons.push('le serveur ne le declare pas en lecture seule');
  } else if (commencePar(ECRIT, ms)) { ecrit = true; raisons.push('nom d outil qui ecrit : ' + nom); }
  else if (commencePar(LECTURE, ms)) { ecrit = false; raisons.push('nom d outil de lecture : ' + nom); }
  else { ecrit = true; raisons.push('outil inconnu : classe ecrivant par precaution'); }

  let portee = 'lecture';
  if (ecrit) {
    const dedans = a.dedans.length > 0;
    const dehors = a.dehors.length + a.urls.length > 0;
    if (dehors && dedans) portee = 'mixte';
    else if (dehors) portee = 'hors-projet';
    else if (dedans) portee = 'projet';
    else portee = 'hors-projet';   // aucun chemin du projet : on ne peut pas garantir
    if (portee === 'hors-projet' && !dehors) {
      raisons.push('aucun chemin du projet dans les arguments : effet a supposer hors projet');
    }
    if (a.urls.length) raisons.push('appel a un service distant : ' + a.urls[0]);
  }

  let annulable = 'aucune';
  if (ecrit) annulable = portee === 'projet' ? 'oui' : (portee === 'mixte' ? 'partiel' : 'non');

  return {
    serveur: String(o.server || ''),
    outil: nom,
    ecrit: ecrit,
    portee: portee,
    annulable: annulable,
    horsProjet: a.dehors.concat(a.urls).slice(0, MAX_CHEMINS),
    dedansProjet: a.dedans.slice(0, MAX_CHEMINS),
    raisons: raisons,
  };
}

/**
 * Texte affiche dans la demande d'approbation, AVANT execution.
 * -> { titre, lignes: [], texte, nonAnnulable: bool }
 */
function annonce(c) {
  const cl = c || {};
  const lignes = [];
  let titre = '';
  const nonAnnulable = cl.ecrit === true && cl.annulable !== 'oui';
  if (!cl.ecrit) {
    titre = 'LECTURE SEULE : rien a annuler';
    lignes.push('MCP ' + cl.serveur + '/' + cl.outil + ' est classe en lecture : aucun fichier du projet n est modifie.');
  } else if (cl.annulable === 'oui') {
    titre = 'ANNULABLE : fichiers du projet (instantane pris avant l appel)';
    lignes.push('Les fichiers du projet sont photographies AVANT l appel : /undo les restaure.');
    lignes.push('Tout ce que le serveur ferait d autre (base, depot, service distant) n est PAS annulable.');
  } else if (cl.annulable === 'partiel') {
    titre = 'PARTIELLEMENT ANNULABLE : projet oui, hors projet NON';
    lignes.push('Les fichiers du projet sont photographies AVANT l appel (/undo les restaure).');
    lignes.push('NON ANNULABLE : les effets hors projet listes ci-dessous ne peuvent pas etre annules.');
  } else {
    titre = 'NON ANNULABLE : cet appel agit hors du projet';
    lignes.push('Aucune restauration automatique possible : l effet se produit chez le serveur, pas dans les fichiers du projet.');
  }
  if (cl.horsProjet && cl.horsProjet.length) {
    lignes.push('Hors projet : ' + cl.horsProjet.slice(0, 4).join(' , '));
  }
  if (cl.dedansProjet && cl.dedansProjet.length) {
    lignes.push('Dans le projet : ' + cl.dedansProjet.slice(0, 4).join(' , '));
  }
  for (const r of (cl.raisons || []).slice(0, 3)) lignes.push('Motif : ' + r);
  return { titre: titre, lignes: lignes, texte: titre + '\n' + lignes.join('\n'),
    nonAnnulable: nonAnnulable };
}

/**
 * Instantane des fichiers du projet AVANT l execution. Reutilise le mecanisme
 * d'undo verifie par hash (checkpoints.js) : /undo restaure cet instantane.
 * -> { ok, nom, fichiers, tronque, raison }
 */
function photographier(ctx) {
  const c = ctx || {};
  if (!c.root) return { ok: false, raison: 'projet inconnu : instantane impossible' };
  let ckpt = null;
  try { ckpt = require('./checkpoints'); } catch (e) {
    return { ok: false, raison: 'module instantane indisponible : ' + String((e && e.message) || e) };
  }
  let snap = null;
  try { snap = ckpt.snapshotProject(c.root, {}); } catch (e) {
    return { ok: false, raison: 'instantane impossible : ' + String((e && e.message) || e) };
  }
  let seq = 0;
  try {
    seq = ckpt.listSnapshots(c.home, c.sessionId).filter((n) => n.slice(-4) !== '.run').length;
  } catch (_) { seq = 0; }
  const nom = String(seq).padStart(6, '0') + '-m' + Date.now().toString(36)
    + Math.floor(Math.random() * 0xffff).toString(16);
  try { ckpt.saveSnapshot(c.home, c.sessionId, nom, snap); } catch (e) {
    return { ok: false, raison: 'instantane non ecrit : ' + String((e && e.message) || e) };
  }
  if (c.run) {
    c.run.mcpSnapshots = c.run.mcpSnapshots || [];
    c.run.mcpSnapshots.push(nom);
  }
  return { ok: true, nom: nom, fichiers: Object.keys(snap.files || {}).length,
    tronque: !!snap.truncated };
}

/** Champs d'audit (journal) pour un appel classe. */
function auditMeta(c) {
  const cl = c || {};
  return { portee: cl.portee || 'inconnu', annulable: cl.annulable || 'inconnu',
    ecrit: cl.ecrit === true };
}

module.exports = {
  classer, annonce, photographier, auditMeta,
  ECRIT, LECTURE, dansProjet, analysesArgs, mots,
};
