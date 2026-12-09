'use strict';
/**
 * E2-1 : PROFILS DE MODELE, lus comme des DONNEES.
 *
 * Aucun seuil n'est ecrit ici : tout vient de sudo-agent/data/model-profiles.json
 * (schema 1). Ce module ne fait que :
 *   1. charger et valider le manifeste ;
 *   2. appliquer les regles de selection dans l'ordre (donnees) ;
 *   3. laisser un administrateur imposer un profil (surcharge explicite) ;
 *   4. recommander un modele du catalogue selon le materiel, en distinguant
 *      la RAM MESUREE de la RAM NON MESUREE (aucune promesse inventee).
 *
 * ASCII only.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');

const FILE = path.join(__dirname, '..', 'data', 'model-profiles.json');
const CATALOGUE = path.join(__dirname, '..', '..', 'models-manifest.json');

let cache = null;

function load(file) {
  if (!file && cache) return cache;
  const f = file || FILE;
  const raw = JSON.parse(fs.readFileSync(f, 'utf8'));
  if (!raw || raw.schema !== 1 || !raw.profils || !raw.selection) {
    throw new Error('manifeste de profils invalide (schema 1 attendu) : ' + f);
  }
  const ids = Object.keys(raw.profils);
  if (!ids.length) throw new Error('manifeste de profils vide : ' + f);
  if (!raw.profils[raw.selection.defaut]) {
    throw new Error('profil par defaut absent du manifeste : ' + raw.selection.defaut);
  }
  for (const id of ids) {
    const p = raw.profils[id];
    for (const k of ['libelle', 'protocole', 'outils_max', 'fenetre_sure', 'budget_prompt_pct']) {
      if (p[k] === undefined || p[k] === null) {
        throw new Error('profil ' + id + ' : champ obligatoire manquant (' + k + ')');
      }
    }
  }
  if (!file) cache = raw;
  return raw;
}

/** Relit le manifeste (tests, ou manifeste modifie par un administrateur). */
function reload(file) { cache = null; return load(file); }

function num(v) { return (typeof v === 'number' && isFinite(v)) ? v : null; }

/**
 * Evalue un bloc "quand" contre un contexte.
 * Cles connues : fournisseur, modele_inconnu, params_max_b, params_min_b,
 *               ram_libre_max_go, ram_totale_min_go, mode ('ou' | 'et').
 * Chaque condition satisfaite est decrite dans `raisons` (pour le journal).
 */
function evalQuand(quand, ctx) {
  const q = quand || {};
  const ou = String(q.mode || 'et').toLowerCase() === 'ou';
  const tests = [];
  if (q.fournisseur !== undefined) {
    tests.push({ ok: String(ctx.fournisseur || 'local') === String(q.fournisseur),
      dit: 'fournisseur ' + String(ctx.fournisseur || 'local') });
  }
  if (q.modele_inconnu !== undefined) {
    tests.push({ ok: !!ctx.modeleInconnu === !!q.modele_inconnu,
      dit: ctx.modeleInconnu ? 'modele inconnu du catalogue' : 'modele connu du catalogue' });
  }
  if (q.params_max_b !== undefined) {
    const p = num(ctx.paramsB);
    if (p !== null) {
      tests.push({ ok: p <= Number(q.params_max_b),
        dit: 'modele ' + p + ' B (<= ' + q.params_max_b + ' B)' });
    }
  }
  if (q.params_min_b !== undefined) {
    const p = num(ctx.paramsB);
    if (p !== null) {
      tests.push({ ok: p >= Number(q.params_min_b),
        dit: 'modele ' + p + ' B (>= ' + q.params_min_b + ' B)' });
    }
  }
  if (q.ram_libre_max_go !== undefined) {
    const r = num(ctx.ramLibreGb);
    if (r !== null) {
      tests.push({ ok: r <= Number(q.ram_libre_max_go),
        dit: 'RAM libre ' + r + ' Go (<= ' + q.ram_libre_max_go + ' Go)' });
    }
  }
  if (q.ram_totale_min_go !== undefined) {
    const r = num(ctx.ramTotaleGb);
    if (r !== null) {
      tests.push({ ok: r >= Number(q.ram_totale_min_go),
        dit: 'RAM totale ' + r + ' Go (>= ' + q.ram_totale_min_go + ' Go)' });
    }
  }
  if (!tests.length) return { ok: false, raisons: [] };
  const ok = ou ? tests.some((t) => t.ok) : tests.every((t) => t.ok);
  const retenues = (ou ? tests.filter((t) => t.ok) : tests.filter((t) => t.ok)).map((t) => t.dit);
  return { ok: ok, raisons: retenues };
}

/**
 * Choisit un profil.
 * entree : { hardware, model, provider, override }
 *   hardware : sortie de hardware.detect() (ramTotalGb, ramFreeGb, ...)
 *   model    : { id, label, paramsB, connu } (connu = present au catalogue)
 *   provider : { type: 'local' | 'externe' | 'cloud' }
 *   override : identifiant de profil impose (administrateur) ou null
 */
function choose(entree) {
  const m = load();
  const e = entree || {};
  const hw = e.hardware || {};
  const model = e.model || {};
  const type = String((e.provider && e.provider.type) || 'local').toLowerCase();
  const fournisseur = (type === 'externe' || type === 'cloud') ? 'externe' : 'local';
  const modeleInconnu = model.connu === false || (!model.id && !model.label);
  const ctx = {
    fournisseur: fournisseur,
    modeleInconnu: modeleInconnu,
    paramsB: num(model.paramsB),
    ramLibreGb: num(hw.ramFreeGb),
    ramTotaleGb: num(hw.ramTotalGb),
  };

  // 1. surcharge explicite de l'administrateur : elle gagne, et elle est dite.
  const ov = e.override != null && String(e.override).trim() !== '' ? String(e.override).trim() : null;
  if (ov) {
    if (!m.profils[ov]) {
      return decorate(m, m.selection.defaut, 'surcharge ignoree : profil inconnu "' + ov + '"', 'auto', null);
    }
    return decorate(m, ov, 'profil impose par l administrateur', 'administrateur', null);
  }

  // 2. regles du manifeste, dans l'ordre.
  for (const regle of m.selection.regles) {
    const r = evalQuand(regle.quand, ctx);
    if (r.ok) {
      return decorate(m, regle.profil, r.raisons.join(' et ') || 'regle du manifeste', 'auto', null);
    }
  }
  // 3. defaut du manifeste.
  return decorate(m, m.selection.defaut, 'aucune regle particuliere (profil par defaut)', 'auto', null);
}

function decorate(m, id, raison, source, avertissement) {
  const p = m.profils[id];
  return {
    id: id,
    libelle: p.libelle,
    protocole: p.protocole,
    outils_max: p.outils_max,
    fenetre_sure: p.fenetre_sure,
    budget_prompt_pct: p.budget_prompt_pct,
    taille_etape: p.taille_etape,
    raison: raison,
    source: source,
    avertissement: avertissement || p.avertissement || null,
    version: m.version,
  };
}

/** Ligne unique, affichable dans le panneau et ecrite dans le journal. */
function describe(choix) {
  const c = choix || {};
  const v = (x) => (x === null || x === undefined ? 'non determine' : String(x));
  return 'Profil modele : ' + v(c.id) + ' (' + (c.raison || 'sans raison') + ')' +
    ' | protocole=' + v(c.protocole) + ' | fenetre_sure=' + v(c.fenetre_sure) +
    ' | outils_max=' + v(c.outils_max) + ' | budget_prompt=' + v(c.budget_prompt_pct) + '%' +
    (c.source === 'administrateur' ? ' | [impose par l administrateur]' : '') +
    (c.avertissement ? ' | AVERTISSEMENT: ' + c.avertissement : '');
}

// --------------------------------------------------------------- recommandation

/** Extrait un nombre de milliards de parametres du libelle ("7B", "1.5B"). */
function paramsFromText(txt) {
  const s = String(txt || '');
  const m = s.match(/(\d+(?:[.,]\d+)?)\s*B\b/i);
  if (!m) return null;
  return Number(String(m[1]).replace(',', '.'));
}

/**
 * Recommande un modele du catalogue pour CE materiel.
 * - RAM mesuree (ram_min_mb) : on l'utilise telle quelle ;
 * - RAM non mesuree : on ne promet rien, on donne le PLANCHER theorique
 *   (taille du fichier) en le disant.
 */
function recommend(hardware, catalogueFile) {
  const hw = hardware || {};
  const f = catalogueFile || CATALOGUE;
  let cat = null;
  try { cat = JSON.parse(fs.readFileSync(f, 'utf8')); } catch (_) { cat = null; }
  const models = (cat && Array.isArray(cat.models)) ? cat.models : [];
  const libre = num(hw.ramFreeGb);
  const total = num(hw.ramTotalGb);
  const dispo = libre != null ? libre : total;

  const lignes = models.map((mod) => {
    const params = paramsFromText(mod.id) || paramsFromText(mod.label);
    const mesure = num(mod.ram_min_mb);
    const fichierGo = num(mod.file_bytes) != null ? Math.round((mod.file_bytes / (1024 * 1024 * 1024)) * 10) / 10 : null;
    let ramGo = null;
    let source = 'non mesure';
    if (mesure != null) { ramGo = Math.round((mesure / 1024) * 10) / 10; source = 'mesuree (ram_min_mb)'; }
    else if (fichierGo != null) { ramGo = fichierGo; source = 'NON MESUREE : plancher theorique = taille du fichier'; }
    const tient = (ramGo != null && dispo != null) ? (dispo >= ramGo * 1.15) : null;
    return {
      id: mod.id, label: mod.label || mod.id, paramsB: params,
      ramRequiseGo: ramGo, ramSource: source, tientSurCePoste: tient,
      licence: mod.license_spdx || 'inconnue', selectable: mod.selectable !== false,
    };
  }).filter((x) => x.selectable && x.paramsB != null);

  // Tri : ceux qui tiennent d'abord, puis le plus capable.
  lignes.sort((a, b) => {
    const ta = a.tientSurCePoste === true ? 0 : 1;
    const tb = b.tientSurCePoste === true ? 0 : 1;
    if (ta !== tb) return ta - tb;
    return (b.paramsB || 0) - (a.paramsB || 0);
  });
  const best = lignes.length ? lignes[0] : null;
  return {
    recommande: best,
    motif: best
      ? (best.tientSurCePoste === true
        ? 'tient sur ce poste (' + dispo + ' Go disponibles, ' + best.ramRequiseGo + ' Go requis, ' + best.ramSource + ')'
        : 'aucun modele du catalogue n a de besoin RAM mesure compatible : choix affiche avec sa reserve (' + best.ramSource + ')')
      : 'catalogue vide ou illisible',
    libreGb: libre, totalGb: total,
    autres: lignes.slice(1, 5),
  };
}

/** Surcharge administrateur lue dans l'environnement ou l'etat local. */
function overrideFrom(stateDir) {
  const env = String(process.env.SUDO_MODEL_PROFILE || '').trim();
  if (env) return env;
  const f = path.join(stateDir || path.join(os.homedir(), '.sudo-studio'), 'model-profile.json');
  try {
    const j = JSON.parse(fs.readFileSync(f, 'utf8'));
    return j && j.profil ? String(j.profil) : null;
  } catch (_) { return null; }
}

/**
 * E4-10 : concurrence DECLAREE par un profil (donnee, pas de seuil en dur).
 * Defaut 1 : un fichier a la fois, comportement inchange. Borne 1..4.
 */
function concurrence(profilId) {
  let id = profilId;
  if (!id) {
    try { id = load().selection.defaut; } catch (_) { return 1; }
  }
  let p = null;
  try { p = load().profils[id]; } catch (_) { p = null; }
  if (!p) return 1;
  const n = Number(p.concurrence);
  if (!isFinite(n) || n < 1) return 1;
  return Math.min(4, Math.floor(n));
}

module.exports = {
  FILE, CATALOGUE, load, reload, choose, describe, recommend,
  paramsFromText, evalQuand, overrideFrom, concurrence,
};
