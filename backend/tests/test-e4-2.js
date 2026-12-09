/**
 * SUDO STUDIO - E4-2 : la page docs/AGENT-BENCH.md ne peut pas mentir.
 *
 * Ce que la suite protege :
 *   R1 le generateur existe, est en stdlib pure et n'ouvre aucun reseau ;
 *   R2 sans resultat, toutes les cellules valent NON MESURE (jamais un 0) ;
 *   R3 avec un resultat factice, les chiffres viennent du JSON et la mediane
 *      est une vraie mediane ;
 *   R4 les compteurs viennent des appels d'outils reels (compteTour) ;
 *   R5 le rapport du banc deterministe porte un champ `compte` par tache ;
 *   R6 la page versionnee est exactement le produit du JSON versionne
 *      (pas de chiffre retouche a la main) ;
 *   R7 la page donne la commande exacte a lancer sur un PC Windows.
 */
'use strict';

const fs = require('fs');
const path = require('path');
const ROOT = path.resolve(__dirname, '..', '..');
const GEN = path.join(ROOT, 'scripts', 'ci', 'bench-report.js');
const PAGE = path.join(ROOT, 'docs', 'AGENT-BENCH.md');

let n = 0, ko = 0;
function ok(nom, cond, detail) {
  n += 1;
  if (cond) { console.log('ok - ' + nom); return; }
  ko += 1;
  console.log('FAIL - ' + nom + (detail ? ' : ' + detail : ''));
}

// --- R1 : generateur autonome, sans reseau --------------------------------
const src = fs.readFileSync(GEN, 'utf8');
ok('R1 generateur present et en stdlib pure',
  /require\('fs'\)/.test(src) && /require\('path'\)/.test(src) &&
  !/require\('(http|https|net|dns|tls|child_process)'\)/.test(src) &&
  !/\bfetch\s*\(/.test(src));
ok('R1b fichiers ASCII', !/[^\x00-\x7F]/.test(src),
  'caractere non ASCII dans bench-report.js');

const bench = require(GEN);

// --- R2 : aucune mesure inventee ------------------------------------------
const vide = bench.construire([], { genere: 'X' });
const lignesVides = vide.split('\n').filter((l) => /^\| (petit|standard|grand|externe|prudent) \|/.test(l));
ok('R2 une ligne par profil du manifeste', lignesVides.length === bench.PROFILS.length,
  'lignes=' + lignesVides.length);
ok('R2b aucune cellule numerique sans mesure',
  lignesVides.every((l) => l.split('|').slice(2, 9).every((c) => c.trim() === bench.NON_MESURE)),
  lignesVides[0]);
ok('R2c la page vide se declare vide', /aucun resultat de banc/.test(vide));

// --- R3 : les chiffres viennent du JSON -----------------------------------
const factice = {
  schema: 'sudo-agent-bench/2', provider: 'fake (deterministe)', modele: 'fake-model',
  commit: 'abc1234', at: '2026-01-02T03:04:05Z',
  tasks: [
    { id: 'T1', profile: 'petit', status: 'TERMINE', ok: true, ms: 100, compte: { appels: 2, appliques: 3, syntaxesRefusees: 1, retoursArriere: 0, reparations: 0 } },
    { id: 'T2', profile: 'petit', status: 'PARTIEL', ok: true, ms: 300, compte: { appels: 2, appliques: 1, syntaxesRefusees: 0, retoursArriere: 1, reparations: 0 } },
    { id: 'T3', profile: 'petit', status: 'ECHEC', ok: false, ms: 200, compte: { appels: 1, appliques: 0, syntaxesRefusees: 0, retoursArriere: 0, reparations: 2 } },
    { id: 'T4', profile: 'grand', status: 'TERMINE', ok: true, ms: 50 },
  ],
};
const lignes = bench.lignesDe(factice, 'x.json');
const petit = lignes.find((l) => l.profil === 'petit');
ok('R3 lignes par profil', lignes.length === 2, 'n=' + lignes.length);
ok('R3b compteurs agreges depuis les appels', petit.appliques === 4 && petit.syntaxesRefusees === 1 &&
  petit.retoursArriere === 1 && petit.reparations === 2, JSON.stringify(petit));
ok('R3c verdicts depuis le statut du moteur', petit.fait === 1 && petit.partiel === 1 && petit.nonFait === 1,
  JSON.stringify([petit.fait, petit.partiel, petit.nonFait]));
ok('R3d mediane reelle', petit.medianeMsFichier === 200, 'mediane=' + petit.medianeMsFichier);
ok('R3e mediane paire arrondie', bench.mediane([10, 20, 30, 41]) === 25, '' + bench.mediane([10, 20, 30, 41]));
ok('R3f profil sans compte -> NON MESURE, pas 0',
  lignes.find((l) => l.profil === 'grand').appliques === null);

const page = bench.construire(lignes, { genere: 'X', sources: ['x.json'], fauxFournisseur: true });
ok('R3g la page remplie cite le modele et le faux fournisseur',
  /fake-model \(faux fournisseur\)/.test(page) && /faux fournisseur/.test(page));
ok('R3h entetes attendus',
  ['Blocs appliques', 'Syntaxes refusees', 'Retours arriere', 'Reparations',
    'Duree mediane / fichier', 'fait', 'partiel', 'non_fait'].every((c) => page.indexOf(c) !== -1));
const coh = bench.coherence([{ nom: 'x.json', json: factice }]);
const pageCoh = bench.construire(lignes, { genere: 'X', coherence: coh, fauxFournisseur: true });
ok('R3i la coherence banc/moteur est affichee',
  /verifications vertes/.test(pageCoh) && coh[0].termine === 2 && coh[0].partiel === 1 &&
  coh[0].echec === 1 && coh[0].ok === 3, JSON.stringify(coh));

// --- R4 : compteurs lus sur les appels reels -------------------------------
const ab = require(path.join(ROOT, 'scripts', 'ci', 'agent-bench.js'));
const compte = ab.compteTour({ calls: [
  { tool: 'write', ok: true }, { tool: 'edit', ok: true },
  { tool: 'edit', ok: false, error: 'echec_syntaxe : accolade non fermee' },
  { tool: 'bash', ok: false, error: 'rollback effectue (retour arriere)' },
  { tool: 'edit', ok: false, error: 'reparation tentee' },
] });
ok('R4 compteTour lit les appels', compte.appels === 5 && compte.appliques === 2 &&
  compte.syntaxesRefusees === 1 && compte.retoursArriere === 1 && compte.reparations === 1,
  JSON.stringify(compte));
ok('R4b compteTour ne devine rien sans appels',
  JSON.stringify(ab.compteTour({})) === JSON.stringify({ appels: 0, appliques: 0, syntaxesRefusees: 0, retoursArriere: 0, reparations: 0 }));

// --- R5 : le rapport versionne porte les compteurs -------------------------
const RAP = path.join(ROOT, 'bench-results', 'agent-bench-report.json');
const rapport = JSON.parse(fs.readFileSync(RAP, 'utf8'));
ok('R5 chaque tache du rapport porte compte()',
  rapport.tasks.every((t) => t.compte && typeof t.compte.appliques === 'number'));
ok('R5b le rapport agrege les compteurs', rapport.measures.compte &&
  typeof rapport.measures.compte.appliques === 'number',
  JSON.stringify(rapport.measures.compte || null));

// --- R6 : la page versionnee est le produit du JSON versionne --------------
const attendu = bench.construire(bench.lignesDe(rapport, 'bench-results/agent-bench-report.json'),
  { sources: ['bench-results/agent-bench-report.json'], genere: 'X',
    coherence: bench.coherence([{ nom: 'bench-results/agent-bench-report.json', json: rapport }]),
    fauxFournisseur: true });
const tableAttendue = attendu.split('\n').filter((l) => l.indexOf('|') === 0);
const versionnee = fs.readFileSync(PAGE, 'utf8');
const tableVersionnee = versionnee.split('\n').filter((l) => l.indexOf('|') === 0);
ok('R6 tableaux identiques (page non retouchee a la main)',
  tableAttendue.join('\n') === tableVersionnee.join('\n'),
  'attendu ' + tableAttendue.length + ' lignes, trouve ' + tableVersionnee.length);
ok('R6b la page nomme sa source', tableVersionnee.join('\n').indexOf('agent-bench-report.json') !== -1);
ok('R6c la page est en ASCII', !/[^\x00-\x7F]/.test(versionnee));

// --- R7 : commande exacte pour un PC Windows -------------------------------
ok('R7 la page donne les commandes PC',
  /bench-agent\.ps1/.test(versionnee) && /bench-report\.js/.test(versionnee) &&
  /agent-final\.ps1/.test(versionnee) && /```powershell/.test(versionnee));
ok('R7b aucun npx, aucun telechargement dans la page', !/npx|npm i |curl |wget /.test(versionnee));

console.log('\nRESULTAT : ' + (n - ko) + ' passed, ' + ko + ' failed');
process.exit(ko ? 1 : 0);
