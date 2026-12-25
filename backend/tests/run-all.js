#!/usr/bin/env node
/**
 * SUDO STUDIO - single test composer (P28).
 *
 * Runs every runnable suite with plain node (zero test-runner dependency):
 *   - backend/tests/test-p*.js  (static suites, no live server needed)
 *   - backend/tests/test-p12-ux.js, test-p13-agent-ui.js (same dir)
 *   - test-extension-complete.js (repo root, needs cwd=repo root)
 *   - backend/tests/test-ai-flow.js ONLY when SUDO_LIVE=1
 *     (live end-to-end: needs the Python runtime on :6000 AND the
 *     backend on its port; without them it fails honestly with
 *     ECONNREFUSED instead of passing).
 *
 * Exit code: 0 when every executed suite passes, 1 otherwise.
 * Usage:
 *   cd backend && npm test            # static suites
 *   cd backend && SUDO_LIVE=1 npm test # static + live AI flow
 */
const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const testsDir = __dirname;
const repoRoot = path.join(testsDir, '..', '..');

// P72-2 : une suite d'ACCEPTATION PRODUIT doit tourner dans un environnement
// vierge (aucune variable SUDO_P70_FASTPATH) et avec le lanceur du produit
// (AgentServer.js). Elle a son propre job CI et n'est donc pas rejouee ici :
// la lancer ici la ferait dependre de l'environnement du compositeur.
const EXCLUES = new Set(['test-p72-product-acceptance.js']);

/**
 * E4-1 : la liste des suites EXECUTEES est une fonction, pour que le test du
 * README veridique (backend/tests/test-e4-1.js) compte EXACTEMENT ce que le
 * compositeur execute, et pas une liste recopiee a la main.
 * @param {{verbose?: boolean}} [opts]
 */
function listeSuites(opts) {
  const o = opts || {};
  const log = o.verbose === false ? function () {} : console.log;
const suites = fs.readdirSync(testsDir)
    .filter((f) => /^test-p.*\.js$/.test(f))
    .filter((f) => {
        if (!EXCLUES.has(f)) return true;
        log('SKIP ' + f + ' (acceptation produit : job CI dedie, environnement vierge)');
        return false;
    })
    .sort()
    .map((f) => ({ file: path.join(testsDir, f), cwd: testsDir }));

// E1-1 : suite PURE (registre, intention, resolution, fonction de suppression
// partagee, corbeille/annulation). Environ 0,2 s, aucun reseau, aucun modele :
// elle est rejouee ici pour que le moteur de decision reste couvert par la CI.
suites.push({ file: path.join(testsDir, 'test-e1-1.js'), cwd: testsDir });
// E1-2 / E1-3 : suites PURE de l etape 2 et 3 (registre, panneau, changements,
// manifeste de build et recette). Quelques secondes, aucun reseau.
suites.push({ file: path.join(testsDir, 'test-e1-2.js'), cwd: testsDir });
suites.push({ file: path.join(testsDir, 'test-e1-3.js'), cwd: testsDir });

// E2 : suites PURES de l etape 2 (profils de modele, materiel, sonde) et de
// l etape 2/3 (modele guide, edition fiable, boucle de verification).
// Quelques secondes, aucun modele reel, aucun reseau sortant.
// D1 : DevOps REEL (moteur d execution, plans/approbations, Docker, Dockerfile,
// Kubernetes, deploiement opt-in, pipelines). Faux docker/kubectl dans le PATH :
// environ 12 s, aucun reseau, aucun vrai Docker.
// E4 : README veridique (le nombre de suites annonce est verifie, pas recopie).
for (const f of ['test-e2-1.js', 'test-e2-2.js', 'test-e2-3.js', 'test-e3-1.js', 'test-e3-2.js', 'test-e3-3.js', 'test-h1-durcissement.js', 'test-d1-devops.js', 'test-e4-1.js', 'test-e4-2.js', 'test-e4-3.js', 'test-e4-4.js', 'test-e4-5.js', 'test-e4-6.js', 'test-e4-7.js', 'test-e4-8.js', 'test-e4-9.js', 'test-e4-10.js', 'test-e4-11.js']) {
    const fp = path.join(testsDir, f);
    if (fs.existsSync(fp)) suites.push({ file: fp, cwd: testsDir });
    else console.log('SKIP ' + f + ' (absent)');
}
// R1 : confinement au projet ouvert (outils de fichiers, shell, session).
// Suite autonome : projets jetables dans tmp, boucle locale, aucun reseau.
for (const f of ['test-r1-confinement.js']) {
  const fp = path.join(testsDir, f);
  if (fs.existsSync(fp)) suites.push({ file: fp, cwd: testsDir });
  else console.log('SKIP ' + f + ' (absent)');
}
suites.push({ file: path.join(repoRoot, 'test-extension-complete.js'), cwd: repoRoot });

if (process.env.SUDO_LIVE === '1') {
    suites.push({ file: path.join(testsDir, 'test-ai-flow.js'), cwd: testsDir });
} else {
    log('SKIP test-ai-flow.js (live E2E needs runtime+backend; rerun with SUDO_LIVE=1)');
}
return suites;
}

if (require.main !== module) {
    // E4-1 : importe par le test du README veridique -> aucune suite n'est
    // executee, on rend seulement de quoi compter.
    module.exports = { listeSuites, EXCLUES, testsDir, repoRoot };
    return;
}

const suites = listeSuites();

let failed = 0;
for (const s of suites) {
    const name = path.relative(repoRoot, s.file);
    console.log('\n' + '='.repeat(64));
    console.log('SUITE ' + name);
    console.log('='.repeat(64));
    const r = spawnSync(process.execPath, [s.file], { cwd: s.cwd, stdio: 'inherit' });
    if (r.status !== 0) {
        console.log('>>> FAILED ' + name + ' (exit ' + r.status + ')');
        failed++;
    } else {
        console.log('>>> PASSED ' + name);
    }
}

console.log('\n' + '='.repeat(64));
console.log('TOTAL: ' + suites.length + ' suites, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
