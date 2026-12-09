'use strict';
/**
 * E4-4 : TRANSACTION TOUT-OU-RIEN PAR ETAPE.
 *
 * Un pas d'agent ecrit N fichiers. Si le 3e bloc sur 4 echoue (syntaxe, bloc
 * introuvable, approbation refusee), le disque doit revenir EXACTEMENT a son
 * etat d'avant le pas : les fichiers modifies reprennent leur contenu d'origine
 * et les fichiers crees disparaissent. La restauration est VERIFIEE par hash
 * (sha256) : on ne dit "restaure" que si le disque le confirme.
 *
 * Un registre sur disque (<racine>/.sudo-agent/tx/<id>.json, ecrit AVANT la
 * premiere ecriture) contient le contenu d'avant. Si le processus meurt en
 * plein pas, `reprendre(racine)` restaure au demarrage suivant : une reprise
 * apres plantage ne laisse pas un projet a moitie ecrit.
 *
 * API reutilisable (E4-B, renommage multi-fichiers) :
 *   const tx = debut(racine, ['a.js', 'b/c.js']);   // instantane + registre
 *   ... ecritures ...
 *   valider(tx);                                    // ou :
 *   const r = restaurer(tx);                        // r.ok, r.verifies, r.restants
 *   reprendre(racine);                              // reprise apres plantage
 *
 * Contraintes : stdlib pure (fs, path, os, crypto), aucun reseau, ASCII only,
 * aucun chemin hors racine (meme regle que editReliable.dansRacine).
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const DIR_REGISTRE = path.join('.sudo-agent', 'tx');
const MAX_FICHIER = 2 * 1024 * 1024; // au-dela, on refuse plutot que de tronquer
const ABSENT = 'ABSENT';

/** Normalise avant hachage (memes regles que editReliable.normaliser). */
function normaliser(s) {
  return String(s === undefined || s === null ? '' : s).replace(/\r\n?/g, '\n');
}

function hacher(texte) {
  if (texte === null || texte === undefined) return ABSENT;
  return crypto.createHash('sha256').update(normaliser(texte), 'utf8').digest('hex');
}

function dansRacine(root, rel) {
  const r = String(rel || '').replace(/\\/g, '/');
  if (!r || r.startsWith('/') || /^[A-Za-z]:/.test(r) || r.split('/').indexOf('..') !== -1) return false;
  try {
    const abs = path.resolve(root, r);
    const base = path.resolve(root) + path.sep;
    return abs === path.resolve(root) || abs.startsWith(base);
  } catch (_) { return false; }
}

function ecrireAtomique(p, texte) {
  const dir = path.dirname(p);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = p + '.tx-tmp';
  fs.writeFileSync(tmp, texte, 'utf8');
  fs.renameSync(tmp, p);
}

function lire(p) {
  try { return { ok: true, texte: fs.readFileSync(p, 'utf8') }; }
  catch (e) { return { ok: false, code: (e && e.code) || 'read_error', texte: '' }; }
}

function dirRegistre(root) { return path.join(root, DIR_REGISTRE); }

/**
 * Ouvre une transaction : instantane des fichiers vises + registre sur disque.
 * -> { id, root, etat: 'ouverte', fichiers: [{ chemin, avantHash, avantTexte }] }
 */
function debut(root, chemins) {
  const r = path.resolve(String(root || process.cwd()));
  const liste = [];
  for (const c of (chemins || [])) {
    const rel = String(c || '').replace(/\\/g, '/');
    if (!rel || liste.indexOf(rel) !== -1) continue;
    if (!dansRacine(r, rel)) {
      const e = new Error('chemin hors projet refuse : ' + rel);
      e.code = 'hors_racine';
      throw e;
    }
    const abs = path.resolve(r, rel);
    const l = lire(abs);
    if (l.ok && l.texte.length > MAX_FICHIER) {
      const e = new Error('fichier trop gros pour une transaction : ' + rel);
      e.code = 'trop_gros';
      throw e;
    }
    liste.push({ chemin: rel, avantHash: l.ok ? hacher(l.texte) : ABSENT, avantTexte: l.ok ? l.texte : null });
  }
  const id = Date.now().toString(36) + '-' + crypto.randomBytes(4).toString('hex');
  const tx = {
    id: id, root: r, etat: 'ouverte', at: new Date().toISOString(),
    fichiers: liste,
    registre: path.join(dirRegistre(r), id + '.json'),
  };
  fs.mkdirSync(dirRegistre(r), { recursive: true });
  ecrireAtomique(tx.registre, JSON.stringify({
    id: tx.id, at: tx.at, etat: tx.etat, root: r,
    fichiers: liste.map((f) => ({ chemin: f.chemin, avantHash: f.avantHash, avantTexte: f.avantTexte })),
  }));
  return tx;
}

/** Marque la transaction comme validee et efface les sauvegardes. */
function valider(tx) {
  if (!tx || !tx.registre) return { ok: false, detail: 'transaction inconnue' };
  try { fs.unlinkSync(tx.registre); } catch (_) {}
  tx.etat = 'validee';
  return { ok: true, fichiers: (tx.fichiers || []).length };
}

/**
 * Remet chaque fichier a l'octet pres, puis VERIFIE par hash.
 * -> { ok, restaures, verifies, restants: [chemin], detail }
 * Tant que la verification n'est pas complete, le registre reste en place.
 */
function restaurer(tx) {
  if (!tx || !tx.fichiers) return { ok: false, detail: 'transaction inconnue', restants: [] };
  let restaures = 0;
  const erreurs = [];
  for (const f of tx.fichiers) {
    const abs = path.resolve(tx.root, f.chemin);
    try {
      if (f.avantTexte === null) {
        if (fs.existsSync(abs)) { fs.unlinkSync(abs); restaures += 1; }
      } else {
        const actuel = lire(abs);
        if (!actuel.ok || hacher(actuel.texte) !== f.avantHash) {
          ecrireAtomique(abs, f.avantTexte);
          restaures += 1;
        }
      }
    } catch (e) {
      erreurs.push(f.chemin + ' : ' + String((e && e.message) || e).slice(0, 120));
    }
  }
  // verification : le disque doit dire exactement l'etat d'avant
  const restants = [];
  for (const f of tx.fichiers) {
    const abs = path.resolve(tx.root, f.chemin);
    let h = ABSENT;
    try {
      const l = lire(abs);
      h = l.ok ? hacher(l.texte) : ABSENT;
    } catch (_) { h = 'ERREUR'; }
    if (h !== f.avantHash) restants.push(f.chemin);
  }
  const ok = restants.length === 0 && erreurs.length === 0;
  if (ok && tx.registre) {
    try { fs.unlinkSync(tx.registre); } catch (_) {}
    tx.etat = 'restauree';
  }
  return {
    ok: ok, restaures: restaures, verifies: tx.fichiers.length - restants.length,
    restants: restants, erreurs: erreurs,
    detail: ok
      ? 'restauration verifiee par hash (' + (tx.fichiers.length) + ' fichier(s))'
      : 'restauration INCOMPLETE : ' + restants.concat(erreurs).join(', '),
  };
}

/** Liste les transactions encore ouvertes (donc interrompues par un plantage). */
function lister(root) {
  const d = dirRegistre(path.resolve(String(root || process.cwd())));
  let noms = [];
  try { noms = fs.readdirSync(d).filter((x) => /\.json$/.test(x)); } catch (_) { return []; }
  const out = [];
  for (const n of noms) {
    const l = lire(path.join(d, n));
    if (!l.ok) continue;
    try {
      const j = JSON.parse(l.texte);
      if (j && j.etat === 'ouverte') out.push(j);
    } catch (_) {
      // registre illisible : on le signale au lieu de l'ignorer
      out.push({ id: n, etat: 'illisible', fichiers: [] });
    }
  }
  return out;
}

/**
 * Reprise : toute transaction laissee ouverte par un plantage est restauree.
 * -> { reprises, ok, details: [...] }
 */
function reprendre(root) {
  const r = path.resolve(String(root || process.cwd()));
  const ouvertes = lister(r);
  const details = [];
  let ok = true;
  for (const j of ouvertes) {
    const tx = {
      id: j.id, root: r, etat: 'ouverte',
      registre: path.join(dirRegistre(r), String(j.id).replace(/[^A-Za-z0-9._-]/g, '_') + '.json'),
      fichiers: (j.fichiers || []).map((f) => ({ chemin: f.chemin, avantHash: f.avantHash, avantTexte: f.avantTexte })),
    };
    const res = restaurer(tx);
    ok = ok && res.ok;
    details.push({ id: j.id, ok: res.ok, detail: res.detail });
  }
  return { reprises: ouvertes.length, ok: ok, details: details };
}

module.exports = { debut, valider, restaurer, reprendre, lister, hacher, dansRacine,
  normaliser, DIR_REGISTRE, ABSENT, MAX_FICHIER };
