#!/usr/bin/env node
/**
 * SUDO STUDIO - E4-2 : BANC AGENT VERSIONNE.
 *
 * Transforme les RESULTATS JSON des bancs en une page unique et versionnable :
 * docs/AGENT-BENCH.md. Aucune mesure n'est inventee : quand une colonne n'a pas
 * ete produite, la cellule vaut exactement "NON MESURE".
 *
 * Entrees acceptees (toutes optionnelles, on peut en passer plusieurs) :
 *   --in bench-results/agent-bench-report.json   (scripts/ci/agent-bench.js)
 *   --in bench-results/summary.json              (scripts/bench-agent.ps1)
 *   --in bench-results/results.jsonl             (une ligne par tache)
 *   --in <json agent-final.ps1>                  (recette sur paquet installe)
 *
 * Usage sur un PC Windows (voir docs/AGENT-BENCH.md) :
 *   node scripts/ci/bench-report.js --in bench-results/agent-bench-report.json
 *
 * Sans --in, le script lit les fichiers presents dans bench-results/ ; s'il n'y
 * en a aucun, il ecrit la page avec toutes les cellules en NON MESURE (c'est
 * l'etat honnete du depot : aucun banc reel n'a tourne ici).
 *
 * Stdlib seulement, aucun reseau, ASCII only.
 */
'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..', '..');
const OUT_DEFAUT = path.join(ROOT, 'docs', 'AGENT-BENCH.md');
const DEFAUTS = [
  path.join(ROOT, 'bench-results', 'agent-bench-report.json'),
  path.join(ROOT, 'bench-results', 'summary.json'),
  path.join(ROOT, 'bench-results', 'results.jsonl'),
];

// profils du manifeste sudo-agent/data/model-profiles.json (+ 'prudent', le
// profil applique quand le modele est inconnu du catalogue : il mesure le
// plancher, pas un modele reel).
const PROFILS = ['petit', 'standard', 'grand', 'externe', 'prudent'];
const NON_MESURE = 'NON MESURE';

function arg(name, def) {
  const i = process.argv.indexOf('--' + name);
  if (i === -1) return def;
  return process.argv[i + 1];
}

function argsAll(name) {
  const out = [];
  process.argv.forEach((a, i) => { if (a === '--' + name && process.argv[i + 1]) out.push(process.argv[i + 1]); });
  return out;
}

function lireJson(f) {
  try {
    const brut = fs.readFileSync(f, 'utf8').trim();
    if (!brut) return null;
    if (f.endsWith('.jsonl')) {
      return { jsonl: brut.split('\n').filter(Boolean).map((l) => {
        try { return JSON.parse(l); } catch (_) { return null; }
      }).filter(Boolean) };
    }
    return JSON.parse(brut);
  } catch (_) { return null; }
}

function mediane(valeurs) {
  const v = (valeurs || []).filter((x) => typeof x === 'number' && isFinite(x)).sort((a, b) => a - b);
  if (!v.length) return null;
  const m = Math.floor(v.length / 2);
  return v.length % 2 ? v[m] : Math.round((v[m - 1] + v[m]) / 2);
}

/** Nom du modele, avec la mention explicite quand ce n'est pas un vrai modele. */
function modeleAffiche(source) {
  const m = source.modele || (source.measures && source.measures.model) ||
    source.model || '';
  const faux = /fake|faux|simul/i.test(String(source.provider || '')) || /fake/i.test(String(m));
  if (!m) return NON_MESURE;
  return faux ? m + ' (faux fournisseur)' : String(m);
}

function entier(n) {
  return typeof n === 'number' && isFinite(n) ? String(n) : NON_MESURE;
}

/** Profil annonce -> libelle de colonne. On ne devine pas : un nom inconnu est
 *  garde tel quel (il apparait en ligne supplementaire plutot que d'etre range
 *  dans un profil au hasard). */
function classerProfil(p) {
  const s = String(p || '').toLowerCase().trim();
  if (PROFILS.indexOf(s) !== -1) return s;
  if (/^petit|small|1\.?5b/.test(s)) return 'petit';
  if (/^grand|large|7b|14b/.test(s)) return 'grand';
  if (/^extern|distant|remote|cloud|api/.test(s)) return 'externe';
  if (/^standard|moyen|3b|4b/.test(s)) return 'standard';
  return s ? s : '(non annonce)';
}

/**
 * Normalise une source JSON en lignes de mesure.
 * Chaque ligne : { profil, modele, machine, date, commit, appliques,
 * syntaxesRefusees, retoursArriere, reparations, medianeMsFichier,
 * fait, partiel, nonFait, source }
 */
function lignesDe(source, nomFichier) {
  const out = [];
  if (!source || typeof source !== 'object') return out;

  const commun = {
    machine: source.machine || source.host || process.env.COMPUTERNAME || NON_MESURE,
    date: source.at || source.date || NON_MESURE,
    commit: source.commit || source.sha || NON_MESURE,
  };

  // 1. rapport de scripts/ci/agent-bench.js (schema sudo-agent-bench/2)
  if (Array.isArray(source.rows) || Array.isArray(source.tasks)) {
    const parProfil = new Map();
    const lignesBrutes = Array.isArray(source.rows) ? source.rows : source.tasks;
    for (const r of lignesBrutes) {
      const p = classerProfil(r.profile || source.profil);
      const agg = parProfil.get(p) || { ms: [], appliques: 0, syntaxesRefusees: 0,
        retoursArriere: 0, reparations: 0, fait: 0, partiel: 0, nonFait: 0, n: 0,
        aCompte: false };
      const c = r.compte || null;
      if (c && typeof c === 'object') {
        agg.aCompte = true;
        agg.appliques += Number(c.appliques) || 0;
        agg.syntaxesRefusees += Number(c.syntaxesRefusees) || 0;
        agg.retoursArriere += Number(c.retoursArriere) || 0;
        agg.reparations += Number(c.reparations) || 0;
      }
      const st = String(r.status || '');
      if (st === 'TERMINE') agg.fait += 1;
      else if (st === 'PARTIEL') agg.partiel += 1;
      else if (st === 'ECHEC' || st === 'EXCEPTION' || st === 'ANNULE') agg.nonFait += 1;
      if (typeof r.ms === 'number' && r.ms > 0) agg.ms.push(r.ms);
      agg.n += 1;
      parProfil.set(p, agg);
    }
    for (const [p, a] of parProfil) {
      out.push({
        profil: p,
        modele: modeleAffiche(source),
        machine: commun.machine, date: commun.date, commit: commun.commit,
        appliques: a.aCompte ? a.appliques : null,
        syntaxesRefusees: a.aCompte ? a.syntaxesRefusees : null,
        retoursArriere: a.aCompte ? a.retoursArriere : null,
        reparations: a.aCompte ? a.reparations : null,
        medianeMsFichier: mediane(a.ms),
        fait: a.fait || null, partiel: a.partiel || null, nonFait: a.nonFait || null,
        source: nomFichier,
      });
    }
    return out;
  }

  // 2. summary.json de scripts/bench-agent.ps1 (compteurs par categorie)
  if (source.taches || source.results || source.summary) {
    const t = source.results || source.taches || source.summary;
    const l = Array.isArray(t) ? {
      n: t.length,
      fait: t.filter((x) => x && (x.ok === true || x.status === 'fait')).length,
      partiel: t.filter((x) => x && x.status === 'partiel').length,
      nonFait: t.filter((x) => x && (x.ok === false || x.status === 'non_fait')).length,
      ms: t.map((x) => x && x.ms).filter((x) => typeof x === 'number'),
      compte: t.reduce((a, x) => {
        const c = (x && x.compte) || {};
        a.appliques += Number(c.appliques) || 0;
        a.syntaxesRefusees += Number(c.syntaxesRefusees) || 0;
        a.retoursArriere += Number(c.retoursArriere) || 0;
        a.reparations += Number(c.reparations) || 0;
        a.vu = a.vu || !!(x && x.compte);
        return a;
      }, { appliques: 0, syntaxesRefusees: 0, retoursArriere: 0, reparations: 0, vu: false }),
    } : null;
    if (l) {
      out.push({
        profil: classerProfil(source.profil || source.profile),
        modele: source.modele || source.model || NON_MESURE,
        machine: source.machine || commun.machine, date: source.at || source.date || commun.date,
        commit: source.commit || commun.commit,
        appliques: l.compte.vu ? l.compte.appliques : null,
        syntaxesRefusees: l.compte.vu ? l.compte.syntaxesRefusees : null,
        retoursArriere: l.compte.vu ? l.compte.retoursArriere : null,
        reparations: l.compte.vu ? l.compte.reparations : null,
        medianeMsFichier: mediane(l.ms),
        fait: l.fait || null, partiel: l.partiel || null, nonFait: l.nonFait || null,
        source: nomFichier,
      });
    }
    return out;
  }

  // 3. JSONL (une ligne par tache)
  if (Array.isArray(source.jsonl)) {
    const t = source.jsonl;
    out.push({
      profil: classerProfil(t[0] && (t[0].profil || t[0].profile)),
      modele: (t[0] && (t[0].modele || t[0].model)) || NON_MESURE,
      machine: commun.machine, date: (t[0] && t[0].at) || NON_MESURE, commit: commun.commit,
      appliques: null, syntaxesRefusees: null, retoursArriere: null, reparations: null,
      medianeMsFichier: mediane(t.map((x) => x && x.ms)),
      fait: t.filter((x) => x && (x.ok === true || x.status === 'fait')).length || null,
      partiel: t.filter((x) => x && x.status === 'partiel').length || null,
      nonFait: t.filter((x) => x && (x.ok === false || x.status === 'non_fait')).length || null,
      source: nomFichier,
    });
    return out;
  }

  // 4. recette agent-final (un seul passage)
  if (source.verdict || source.statut) {
    out.push({
      profil: classerProfil(source.profil),
      modele: source.modele || source.model || NON_MESURE,
      machine: commun.machine, date: commun.date, commit: commun.commit,
      appliques: null, syntaxesRefusees: null, retoursArriere: null, reparations: null,
      medianeMsFichier: null,
      fait: source.verdict === 'fait' ? 1 : null,
      partiel: source.verdict === 'partiel' ? 1 : null,
      nonFait: (source.verdict === 'non_fait' || source.statut === 'ECHEC') ? 1 : null,
      source: nomFichier,
    });
  }
  return out;
}

function tableau(lignes) {
  const entetes = ['Profil', 'Blocs appliques', 'Syntaxes refusees', 'Retours arriere',
    'Reparations', 'Duree mediane / fichier', 'fait', 'partiel', 'non_fait',
    'Modele', 'Machine', 'Date', 'Commit', 'Source'];
  const sep = entetes.map(() => '---');
  const corps = PROFILS.map((p) => {
    const l = lignes.find((x) => x.profil === p);
    if (!l) return [p, NON_MESURE, NON_MESURE, NON_MESURE, NON_MESURE, NON_MESURE,
      NON_MESURE, NON_MESURE, NON_MESURE, NON_MESURE, NON_MESURE, NON_MESURE, NON_MESURE, 'aucun resultat'];
    return [p, entier(l.appliques), entier(l.syntaxesRefusees), entier(l.retoursArriere),
      entier(l.reparations),
      typeof l.medianeMsFichier === 'number' ? (l.medianeMsFichier + ' ms') : NON_MESURE,
      entier(l.fait), entier(l.partiel), entier(l.nonFait),
      l.modele, l.machine, l.date, l.commit, l.source];
  });
  const autres = lignes.filter((x) => PROFILS.indexOf(x.profil) === -1);
  for (const l of autres) {
    corps.push([l.profil, entier(l.appliques), entier(l.syntaxesRefusees), entier(l.retoursArriere),
      entier(l.reparations),
      typeof l.medianeMsFichier === 'number' ? (l.medianeMsFichier + ' ms') : NON_MESURE,
      entier(l.fait), entier(l.partiel), entier(l.nonFait),
      l.modele, l.machine, l.date, l.commit, l.source]);
  }
  return [entetes, sep].concat(corps).map((r) => '| ' + r.join(' | ') + ' |').join('\n');
}

/** Construit la page markdown (fonction pure : testable sans disque). */
function construire(lignes, meta) {
  const m = meta || {};
  const aucune = !lignes.length;
  const txt = [];
  txt.push('# AGENT - BANC VERSIONNE');
  txt.push('');
  txt.push('Page generee par `node scripts/ci/bench-report.js` a partir des resultats');
  txt.push('JSON des bancs. **Aucun chiffre n\'est saisi a la main** : chaque cellule');
  txt.push('vient d\'un fichier de resultats, et une mesure absente s\'ecrit `NON MESURE`.');
  txt.push('Les lignes vides (petit/standard/grand/externe) signifient qu\'aucun banc');
  txt.push('n\'a tourne avec ces profils dans ce depot.');
  txt.push('');
  txt.push('Genere le : ' + (m.genere || new Date().toISOString()));
  txt.push('');
  txt.push('## Tableau par profil');
  txt.push('');
  txt.push(tableau(lignes));
  txt.push('');
  txt.push('## Comment remplir cette page sur votre PC (Windows, modele reel)');
  txt.push('');
  txt.push('```powershell');
  txt.push('# 1. runtime + backend demarres, modele charge (voir docs/INSTALL.md)');
  txt.push('cd <depot Sudo-studio>');
  txt.push('powershell -ExecutionPolicy Bypass -File scripts\\bench-agent.ps1');
  txt.push('#    -> ecrit bench-results\\summary.json + bench-results\\results.jsonl');
  txt.push('');
  txt.push('# 2. banc deterministe du moteur (faux fournisseur, sans modele)');
  txt.push('node scripts/ci/agent-bench.js --json bench-results\\agent-bench-report.json');
  txt.push('');
  txt.push('# 3. recette sur le paquet INSTALLE');
  txt.push('powershell -ExecutionPolicy Bypass -File scripts\\agent-final.ps1');
  txt.push('');
  txt.push('# 4. generation de cette page');
  txt.push('node scripts/ci/bench-report.js');
  txt.push('git add docs/AGENT-BENCH.md bench-results');
  txt.push('```');
  txt.push('');
  if (m.coherence) {
    const c = m.coherence;
    txt.push('## Coherence : taux du banc contre statuts du moteur');
    txt.push('');
    txt.push('| Source | taches | verifications vertes | TERMINE | PARTIEL | ECHEC |');
    txt.push('| --- | --- | --- | --- | --- | --- |');
    for (const l of c) {
      txt.push('| ' + [l.source, l.total, l.ok, l.termine, l.partiel, l.echec].join(' | ') + ' |');
    }
    txt.push('');
    txt.push('Une tache peut avoir toutes ses verifications vertes et un statut');
    txt.push('`PARTIEL`/`ECHEC` : les verifications disent ce qui est sur le disque,');
    txt.push('le statut dit ce que le moteur a conclu. Les deux sont affiches pour');
    txt.push('qu\'aucun des deux ne soit pris pour l\'autre.');
    txt.push('');
  }
  txt.push('Le profil se lit dans le journal du moteur (`profil de capacite`). Les');
  txt.push('compteurs `blocs appliques`, `syntaxes refusees`, `retours arriere` et');
  txt.push('`reparations` viennent des appels d\'outils reels du tour (champ `compte`) ;');
  txt.push('s\'ils manquent, la cellule vaut `NON MESURE` plutot qu\'un zero trompeur.');
  txt.push('');
  txt.push(aucune
    ? 'Etat actuel : **aucun resultat de banc dans le depot** -> toutes les cellules sont `NON MESURE`.'
    : 'Etat actuel : ' + lignes.length + ' ligne(s) de mesure lue(s) dans ' +
      (m.sources || []).join(', ') + '.');
  if (m.fauxFournisseur) {
    txt.push('');
    txt.push('ATTENTION : au moins une source vient d\'un **faux fournisseur**');
    txt.push('(banc deterministe, sans modele charge). Ces chiffres disent ce que le');
    txt.push('MOTEUR fait, pas ce qu\'un modele sait faire : la recette sur un modele');
    txt.push('reel reste `NON MESURE` tant que `scripts/bench-agent.ps1` n\'a pas');
    txt.push('tourne sur une machine avec le modele charge.');
  }
  txt.push('');
  return txt.join('\n');
}

function coherence(sources) {
  const out = [];
  for (const s of sources) {
    const t = Array.isArray(s.json && s.json.tasks) ? s.json.tasks : null;
    if (!t || !t.length) continue;
    const n = (st) => t.filter((x) => String(x && x.status) === st).length;
    out.push({
      source: s.nom, total: t.length,
      ok: t.filter((x) => x && x.ok === true).length,
      termine: n('TERMINE'), partiel: n('PARTIEL'), echec: n('ECHEC'),
    });
  }
  return out.length ? out : null;
}

function main() {
  const entrees = argsAll('in');
  const fichiers = entrees.length ? entrees : DEFAUTS;
  const lignes = [];
  const sources = [];
  const brutes = [];
  for (const f of fichiers) {
    const abs = path.isAbsolute(f) ? f : path.join(ROOT, f);
    if (!fs.existsSync(abs)) continue;
    const j = lireJson(abs);
    if (!j) continue;
    const l = lignesDe(j, path.relative(ROOT, abs));
    if (l.length) {
      lignes.push.apply(lignes, l);
      sources.push(path.relative(ROOT, abs));
      brutes.push({ nom: path.relative(ROOT, abs), json: j });
    }
  }
  const sortie = arg('out', OUT_DEFAUT);
  const abs = path.isAbsolute(sortie) ? sortie : path.join(ROOT, sortie);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, construire(lignes, {
    sources, genere: new Date().toISOString(), coherence: coherence(brutes),
    fauxFournisseur: brutes.some((b) => /fake|faux|simul/i.test(String(b.json && b.json.provider || ''))),
  }), 'utf8');
  console.log('Page ecrite : ' + path.relative(ROOT, abs));
  console.log('Lignes de mesure : ' + lignes.length +
    (lignes.length ? '' : ' (toutes les cellules sont NON MESURE)'));
  return 0;
}

module.exports = { construire, lignesDe, tableau, mediane, classerProfil, coherence,
  NON_MESURE, PROFILS };

if (require.main === module) process.exit(main());
