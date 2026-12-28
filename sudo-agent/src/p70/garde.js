'use strict';
// R4-4 : garde-fou du chemin rapide. Il ne traite une OPERATION DE FICHIER que
// si la demande est courte et imperative (une proposition, 25 mots au plus,
// un verbe d'operation dans les trois premiers mots) ET si la cible est un
// chemin plausible (pas une phrase, pas de ponctuation de fin, 120 caracteres
// au plus). Sinon la demande part au modele : jamais un mkdir d'une phrase.
const intent = require('./intent');

const OPS = new Set();
for (const list of Object.values(intent.VERBS || {})) for (const v of list) OPS.add(intent.fold(v));
const MAX_MOTS = 25;
const MAX_CIBLE = 120;

function verifier(prompt) {
  const raw = String(prompt || '').trim();
  const mots = raw.split(/\s+/).filter(Boolean);
  // Pas de verbe d'operation fichier : la demande n'est pas concernee (aide,
  // annulation, reprise... gerees par le registre).
  const indexVerbe = mots.findIndex((m) => OPS.has(intent.fold(m)));
  if (indexVerbe === -1) return { ok: true, applicable: false };
  if (mots.length > MAX_MOTS) return { ok: false, why: 'plus de ' + MAX_MOTS + ' mots (' + mots.length + ')' };
  if (/[\r\n]/.test(raw)) return { ok: false, why: 'plusieurs lignes' };
  // Une seule proposition : pas de deuxieme phrase (point suivi d'un espace),
  // les noms de fichiers (a.txt) ne comptent pas.
  if (/[.!?]\s+\S/.test(raw.replace(/\b[\w-]+\.\w{1,6}\b/g, 'X'))) return { ok: false, why: 'plusieurs propositions' };
  if (indexVerbe > 2) return { ok: false, why: 'verbe d operation hors des trois premiers mots' };
  const verbe = mots[indexVerbe];
  const ex = intent.extractTarget(raw, intent.fold(verbe));
  const cible = ex && ex.target ? String(ex.target) : '';
  if (cible) {
    if (cible.length > MAX_CIBLE) return { ok: false, why: 'cible de plus de ' + MAX_CIBLE + ' caracteres' };
    if (/[.!?;:,]$/.test(cible)) return { ok: false, why: 'cible terminee par une ponctuation (phrase)' };
    if (ex.how !== 'guillemets' && /\s/.test(cible)) return { ok: false, why: 'cible = une phrase, pas un chemin' };
  }
  return { ok: true, applicable: true, cible: cible };
}

module.exports = { verifier, MAX_MOTS, MAX_CIBLE };
