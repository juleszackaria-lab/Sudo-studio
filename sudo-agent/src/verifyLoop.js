'use strict';
/**
 * E2-2 : BOUCLE DE VERIFICATION.
 *
 * Apres une modification, le moteur lance LUI-MEME la commande adaptee au
 * projet, si l'outil est detecte, avec un delai maximum. L'erreur RELLE
 * (tronquee) revient au modele, qui a droit a DEUX cycles au maximum. Ensuite
 * le rapport est honnete : fait, partiel, non fait : jamais "ca devrait
 * marcher".
 *
 * Regles produit :
 *   - aucune commande inventee : si rien n'est detecte, on le dit ;
 *   - jamais de shell arbitraire : tableau d'arguments, cwd = racine projet ;
 *   - delai borne, sortie bornee (l'echec ne noie pas le contexte) ;
 *   - l'outil absent est dit ABSENT, ce n'est pas un echec du code.
 *
 * ASCII only, stdlib seulement.
 */

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const DELAI_DEFAUT_MS = 120000;
const SORTIE_MAX = 2000;
const LIGNES_MAX = 40;

function existe(p) { try { return fs.existsSync(p); } catch (_) { return false; } }

function lireJson(p) {
  try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch (_) { return null; }
}

/** L'outil repond-il sur ce poste ? (une seule sonde, courte) */
function outilDispo(nom) {
  const r = spawnSync(nom, ['--version'], { encoding: 'utf8', timeout: 6000 });
  return !!r && r.status === 0;
}

/**
 * Detecte la (ou les) commande(s) de verification du projet.
 * -> { ok, commandes: [{ id, libelle, cmd, args, why }], projet }
 * Priorite : test > build > lint (on verifie d'abord ce qui CASSE).
 */
function detecterCommandes(root) {
  const r = String(root || '');
  const out = [];
  let projet = 'inconnu';

  const pkg = existe(path.join(r, 'package.json')) ? lireJson(path.join(r, 'package.json')) : null;
  if (pkg) {
    projet = 'node';
    const scripts = (pkg && pkg.scripts) || {};
    const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
    if (scripts.test) out.push({ id: 'npm-test', libelle: 'npm test', cmd: npm, args: ['test', '--silent'], why: 'script test du package.json' });
    if (scripts.build) out.push({ id: 'npm-build', libelle: 'npm run build', cmd: npm, args: ['run', 'build', '--silent'], why: 'script build du package.json' });
    if (scripts.lint) out.push({ id: 'npm-lint', libelle: 'npm run lint', cmd: npm, args: ['run', 'lint', '--silent'], why: 'script lint du package.json' });
  }
  if (existe(path.join(r, 'pubspec.yaml'))) {
    projet = projet === 'inconnu' ? 'flutter' : projet;
    out.push({ id: 'flutter-analyze', libelle: 'flutter analyze', cmd: 'flutter', args: ['analyze', '--no-pub'], why: 'projet Flutter/Dart (pubspec.yaml)' });
  }
  if (existe(path.join(r, 'pyproject.toml')) || existe(path.join(r, 'pytest.ini')) || existe(path.join(r, 'tests'))) {
    if (projet === 'inconnu') projet = 'python';
    out.push({ id: 'pytest', libelle: 'python -m pytest -q', cmd: process.platform === 'win32' ? 'python' : 'python3',
      args: ['-m', 'pytest', '-q'], why: 'projet Python (pytest)' });
  }
  if (existe(path.join(r, 'Cargo.toml'))) {
    if (projet === 'inconnu') projet = 'rust';
    out.push({ id: 'cargo-check', libelle: 'cargo check', cmd: 'cargo', args: ['check', '--quiet'], why: 'projet Rust (Cargo.toml)' });
  }
  if (existe(path.join(r, 'go.mod'))) {
    if (projet === 'inconnu') projet = 'go';
    out.push({ id: 'go-build', libelle: 'go build ./...', cmd: 'go', args: ['build', './...'], why: 'projet Go (go.mod)' });
  }
  return { ok: out.length > 0, commandes: out, projet: projet };
}

/** Tronque une sortie pour le modele : dernieres lignes, bornees, marquees. */
function tronquer(txt) {
  const brut = String(txt || '');
  const lignes = brut.split(/\r?\n/).filter((l) => l.trim().length);
  const gardees = lignes.slice(-LIGNES_MAX);
  let s = gardees.join('\n');
  if (s.length > SORTIE_MAX) s = s.slice(s.length - SORTIE_MAX);
  return { texte: s, tronquee: lignes.length > gardees.length || brut.length > SORTIE_MAX,
    lignesTotal: lignes.length };
}

/**
 * Lance UNE verification.
 * opt : { root, id (commande voulue), delaiMs, sonde (bool) }
 * -> { ok, id, libelle, code, ms, erreur, sortie, tronquee, absent }
 */
function verifier(opt) {
  const o = opt || {};
  const det = detecterCommandes(o.root);
  if (!det.ok) {
    return { ok: false, code: 'aucune_commande', absent: true,
      detail: 'aucune commande de verification detectee (ni npm test/build/lint, ni flutter, ni pytest, ni cargo, ni go)' };
  }
  const choisie = o.id ? det.commandes.find((c) => c.id === o.id) : det.commandes[0];
  if (!choisie) return { ok: false, code: 'commande_inconnue', detail: 'commande demandee absente du projet : ' + o.id };
  if (o.sonde !== false && !outilDispo(choisie.cmd)) {
    return { ok: false, code: 'outil_absent', absent: true, id: choisie.id, libelle: choisie.libelle,
      detail: 'outil absent du PATH (' + choisie.cmd + ') : verification NON faite, ce n est pas un echec du code' };
  }
  const t0 = Date.now();
  const r = spawnSync(choisie.cmd, choisie.args, {
    cwd: o.root, encoding: 'utf8', timeout: o.delaiMs || DELAI_DEFAUT_MS,
    windowsHide: true, env: Object.assign({}, process.env, { CI: '1' }),
  });
  const ms = Date.now() - t0;
  const brut = String((r && r.stdout) || '') + '\n' + String((r && r.stderr) || '');
  const tr = tronquer(brut);
  const timeout = !!(r && (r.signal === 'SIGTERM' || r.error && /ETIMEDOUT|timed? ?out/i.test(String(r.error.message))));
  return {
    ok: !!r && r.status === 0 && !timeout,
    id: choisie.id, libelle: choisie.libelle, why: choisie.why,
    code: timeout ? 'timeout' : (r && typeof r.status === 'number' ? r.status : 'inconnu'),
    ms: ms, sortie: tr.texte, tronquee: tr.tronquee, lignesTotal: tr.lignesTotal,
    detail: timeout ? ('delai depasse (' + Math.round((o.delaiMs || DELAI_DEFAUT_MS) / 1000) + ' s)')
      : (r && r.status === 0 ? 'verification passee' : 'verification en echec (code ' + (r && r.status) + ')'),
  };
}

/**
 * BOUCLE : verifie, laisse le modele reparer, re-verifie. DEUX CYCLES MAX.
 * opt : { root, delaiMs, reparer: async (rapport) => ({ corrige: bool, detail }) ,
 *         maxCycles (defaut 2) }
 * -> { verdict: 'fait'|'partiel'|'non_fait'|'non_verifiable', cycles: [...], rapport }
 */
async function boucle(opt) {
  const o = opt || {};
  const maxCycles = Math.max(1, Math.min(2, Number(o.maxCycles) || 2));
  const cycles = [];
  let dernier = null;
  for (let c = 1; c <= maxCycles; c++) {
    dernier = verifier({ root: o.root, id: o.id, delaiMs: o.delaiMs, sonde: c === 1 ? o.sonde : false });
    cycles.push({ cycle: c, ok: dernier.ok, id: dernier.id || null, libelle: dernier.libelle || null,
      code: dernier.code, ms: dernier.ms || 0, detail: dernier.detail,
      sortie: dernier.sortie || '', absent: !!dernier.absent });
    if (dernier.ok) break;
    if (dernier.absent || dernier.code === 'aucune_commande') break;   // rien a verifier : inutile d'insister
    if (c === maxCycles) break;
    if (typeof o.reparer !== 'function') break;
    const rep = await o.reparer(dernier);
    cycles[cycles.length - 1].reparation = rep && rep.detail ? String(rep.detail).slice(0, 400) : 'aucune';
    if (!rep || rep.corrige !== true) break;
  }
  // Verdict honnete
  let verdict = 'non_fait';
  if (dernier && dernier.ok) verdict = 'fait';
  else if (dernier && dernier.absent) verdict = 'non_verifiable';
  else if (cycles.length > 1 && cycles.some((c) => c.ok)) verdict = 'partiel';
  const dernierCycle = cycles[cycles.length - 1] || {};
  const rapport = (verdict === 'fait'
    ? 'Verifie : ' + (dernierCycle.libelle || 'commande projet') + ' passe (' + (dernierCycle.ms || 0) + ' ms, ' +
      cycles.length + ' cycle(s)).'
    : verdict === 'non_verifiable'
      ? 'Non verifiable ici : ' + (dernierCycle.detail || 'outil absent') + '. La modification n a pas ete verifiee.'
      : 'Non verifie : ' + (dernierCycle.libelle || 'commande projet') + ' echoue encore (' + cycles.length +
        ' cycle(s) au maximum). Le code ecrit n est PAS valide par la verification ; l erreur reelle est ci-dessus.');
  return { verdict, cycles, rapport, derniere: dernier };
}

module.exports = { detecterCommandes, verifier, boucle, tronquer, outilDispo,
  DELAI_DEFAUT_MS, SORTIE_MAX, LIGNES_MAX };
