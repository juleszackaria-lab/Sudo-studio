'use strict';
// R4-6 : dossier de travail = sous-dossier de la racine ouverte.
// - La racine (dossier ouvert) reste la SEULE limite de confinement.
// - Une demande "dossier de travail X" / "travaille dans X" fixe X (relatif a la
//   racine) ; les chemins relatifs des outils sont alors resolus dans X.
// - Un chemin absolu hors racine est refuse : rien n'est lu ni ecrit ailleurs ;
//   l'agent propose d'ouvrir ce dossier dans l'editeur.
const fs = require('fs');
const path = require('path');

const DEMANDE = /(?:dossier de travail|travaill\w* dans(?: le dossier| le sous-dossier)?)\s*:?\s*["']?([A-Za-z0-9_][A-Za-z0-9_.\-\/\\]*)["']?/i;

// Chemin relatif demande : sans "..", sans chemin absolu.
function demande(prompt) {
  const m = DEMANDE.exec(String(prompt || ''));
  if (!m) return null;
  return m[1].replace(/[\\\/]+$/, '');
}

// Premier chemin absolu du message qui est hors de la racine (ou null).
function horsRacine(prompt, root) {
  const re = /(^|\s)((?:[A-Za-z]:[\\\/]|\/)[^\s"']*)/g;
  const r = path.resolve(String(root || ''));
  let m;
  while ((m = re.exec(String(prompt || ''))) !== null) {
    const cible = m[2];
    const abs = path.resolve(cible);
    if (abs !== r && abs.indexOf(r + path.sep) !== 0) return cible;
  }
  return null;
}

// Valide X comme sous-dossier EXISTANT de la racine. Retourne { ok, rel } ou { ok:false, reason }.
function dossierDansRacine(root, rel) {
  const r = fs.realpathSync(String(root));
  const cand = String(rel || '').replace(/\\/g, '/');
  if (!cand || path.isAbsolute(cand) || /^[A-Za-z]:/.test(cand)) return { ok: false, reason: 'chemin non relatif' };
  const abs = path.resolve(r, cand);
  if (abs !== r && abs.indexOf(r + path.sep) !== 0) return { ok: false, reason: 'hors de la racine' };
  let st = null;
  try { st = fs.statSync(abs); } catch (_) { return { ok: false, reason: 'dossier introuvable' }; }
  if (!st.isDirectory()) return { ok: false, reason: 'pas un dossier' };
  const relOut = path.relative(r, abs).split(path.sep).join('/');
  return { ok: true, rel: relOut || '' };
}

// Ancre un chemin d'outil relatif dans le dossier de travail (confinement = racine).
function ancrer(workDir, raw) {
  if (!workDir || typeof raw !== 'string') return raw;
  if (path.isAbsolute(raw) || /^[A-Za-z]:/.test(raw) || raw.indexOf('~') === 0) return raw;
  return path.posix.join(String(workDir).replace(/\\/g, '/'), raw.replace(/\\/g, '/'));
}

module.exports = { demande, horsRacine, dossierDansRacine, ancrer };
