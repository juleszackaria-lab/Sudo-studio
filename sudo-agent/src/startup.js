// R23-7 : chrono de demarrage. Chaque phase (editeur, fenetre, extension,
// backend, runtime, modele, agent) est horodatee et journalisee avec sa duree.
// Regles tenues ici :
//   - jamais bloquant : on mesure, on n'attend rien ;
//   - aucun appel reseau ;
//   - le chargement du modele n'entre JAMAIS dans le chemin de l'interface :
//     c'est une phase separee, faite en tache de fond, qui peut echouer sans
//     empecher la fenetre de s'afficher.
// Le journal est un JSONL (une ligne par phase) + une fonction de resume.
'use strict';

const fs = require('fs');
const path = require('path');

function journalPath(home) {
  const h = home || process.env.SUDO_STUDIO_HOME || path.join(require('os').homedir(), '.sudo-studio');
  return path.join(h, 'logs', 'startup.jsonl');
}

class Chrono {
  constructor(opts) {
    opts = opts || {};
    this.nom = opts.nom || 'processus';
    this.home = opts.home;
    this.t0 = Number.isFinite(opts.t0) ? opts.t0 : Date.now();
    this.phases = [];
    this.log = typeof opts.log === 'function' ? opts.log : null;
  }

  /** Ouvre une phase. Rend un jeton a passer a fin(). */
  debut(nom) {
    return { nom: String(nom), t: Date.now() };
  }

  /** Ferme une phase et journalise sa duree. Ne jette jamais. */
  fin(jeton, detail) {
    if (!jeton) return 0;
    const ms = Math.max(0, Date.now() - jeton.t);
    this.phases.push({ phase: jeton.nom, ms: ms, depuisDebut: Math.max(0, jeton.t - this.t0) + ms });
    const ligne = { ts: new Date().toISOString(), composant: this.nom, phase: jeton.nom, ms: ms,
      detail: detail === undefined ? undefined : String(detail).slice(0, 200) };
    try { this._ecrire(ligne); } catch (_) { /* un journal ne casse jamais un demarrage */ }
    if (this.log) { try { this.log('demarrage ' + this.nom + ' : ' + jeton.nom + ' = ' + ms + ' ms'); } catch (_) {} }
    return ms;
  }

  /** Mesure une fonction. Si elle jette, la phase est close quand meme. */
  mesurer(nom, fn, detail) {
    const j = this.debut(nom);
    try { const r = fn(); this.fin(j, detail); return r; }
    catch (e) { this.fin(j, 'echec : ' + String((e && e.message) || e).slice(0, 120)); throw e; }
  }

  /** Mesure une promesse. N'attend rien d'autre que elle. */
  async mesurerAsync(nom, fn, detail) {
    const j = this.debut(nom);
    try { const r = await fn(); this.fin(j, detail); return r; }
    catch (e) { this.fin(j, 'echec : ' + String((e && e.message) || e).slice(0, 120)); throw e; }
  }

  _ecrire(ligne) {
    const f = journalPath(this.home);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.appendFileSync(f, JSON.stringify(ligne) + '\n', 'utf8');
  }

  /** Resume lisible, en francais. */
  resume() {
    const total = this.phases.reduce((a, p) => a + p.ms, 0);
    return { composant: this.nom, total_ms: total,
      phases: this.phases.map((p) => p.phase + ' ' + p.ms + ' ms').join(', ') };
  }
}

/** Relit le journal de demarrage (pour l'interface et pour le diagnostic). */
function lireJournal(home, limite) {
  try {
    const brut = fs.readFileSync(journalPath(home), 'utf8');
    const lignes = brut.split('\n').filter(Boolean).slice(-(limite || 200));
    return lignes.map((l) => { try { return JSON.parse(l); } catch (_) { return null; } }).filter(Boolean);
  } catch (_) { return []; }
}

/** Duree cumulee par composant et par phase, en francais, pour l'affichage. */
function resumeDemarrage(home) {
  const l = lireJournal(home, 300);
  const parComposant = new Map();
  for (const x of l) {
    if (!parComposant.has(x.composant)) parComposant.set(x.composant, new Map());
    const m = parComposant.get(x.composant);
    m.set(x.phase, (m.get(x.phase) || 0) + (Number(x.ms) || 0));
  }
  const out = [];
  for (const [comp, m] of parComposant) {
    for (const [phase, ms] of m) out.push({ composant: comp, phase: phase, ms: ms });
  }
  return out;
}

module.exports = { Chrono, journalPath, lireJournal, resumeDemarrage };
