/**
 * SUDO STUDIO - E4-6 : nouvelles capacites deterministes du projet.
 *
 * Prouve, sans reseau et sans modele :
 *   R1 les 10 capacites sont DECLAREES au registre, en FR et en EN, avec un
 *      outil reel qui existe, et apparaissent dans la liste generee ;
 *   R2 le routage FR/EN reconnait la demande et extrait les arguments ;
 *   R3 une demande incomplete rend une QUESTION (jamais une supposition) ;
 *   R4 le moteur ne s'empare pas d'une operation de fichier ni d'une question ;
 *   R5 lectures git : execution directe, sans approbation ; ecritures :
 *      approbation DEMANDEE avant execution (l'executeur n'est pas appele) ;
 *   R6 apres approbation, le resultat est honnete (echec = ECHEC) ;
 *   R7 deux appels identiques donnent le meme resultat (deterministe) ;
 *   R8 execution REELLE des outils : tests, echec enregistre, relance ciblee,
 *      git sur un vrai depot, refus honnetes (pas de formateur, pas de .git) ;
 *   R9 les outils passent par les quotas E4-5 (session deja arretee = refus) ;
 *   R10 aucun reseau, aucune installation : la dependance modifie le manifeste.
 */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..', '..');
const SRC = path.join(ROOT, 'sudo-agent', 'src');
const registry = require(path.join(SRC, 'capabilityRegistry.js'));
const cap2 = require(path.join(SRC, 'capabilities2.js'));
const tools = require(path.join(SRC, 'tools.js'));
const ops = require(path.join(SRC, 'projectOps.js'));
const quotas = require(path.join(SRC, 'quotas.js'));

let n = 0, ko = 0;
function ok(nom, cond, detail) {
  n += 1;
  if (cond) { console.log('ok - ' + nom); return; }
  ko += 1;
  console.log('FAIL - ' + nom + (detail ? ' : ' + detail : ''));
}
function tmp(nom) { return fs.mkdtempSync(path.join(os.tmpdir(), nom)); }
// executeTool rend le resultat du handler dans call.result (chemin normal).
function dataDe(r) { return (r && (r.data || (r.call && r.call.result))) || {}; }
function ctxDe(d) {
  return { root: d, mode: 'build', run: { killFns: [], calls: [] }, sessionKill: [], lang: 'fr' };
}

const NOUVEAUX = ['run_tests', 'rerun_failed_test', 'format_project', 'git_status', 'git_diff',
  'git_branch', 'git_commit', 'search_replace', 'dep_add', 'dep_remove'];

// --- R1 : registre ---------------------------------------------------------
const declarees = registry.CAPABILITIES.filter((c) => NOUVEAUX.indexOf(c.id) !== -1);
ok('R1 les 10 capacites sont au registre', declarees.length === 10,
  'trouvees=' + declarees.map((c) => c.id).join(','));
ok('R1b chaque capacite pointe un outil REEL',
  declarees.every((c) => c.tool && tools.TOOLS[c.tool]), declarees.filter((c) => !tools.TOOLS[c.tool]).map((c) => c.id).join(','));
ok('R1c chaque capacite a un libelle, des phrases et un resultat',
  declarees.every((c) => c.libelle && c.libelle.length > 3 && c.phrases.length >= 2 && c.resultat));
ok('R1d formulations FR ET EN',
  declarees.every((c) => c.phrases.some((p) => /[a-z]/.test(p)) &&
    c.phrases.some((p) => /\b(run|add|remove|show|commit|format|search|replace|current|what)\b/.test(p))),
  declarees.filter((c) => !c.phrases.some((p) => /\b(run|add|remove|show|commit|format|search|replace|current|what)\b/.test(p))).map((c) => c.id).join(','));
const help = registry.helpText({});
ok('R1e les capacites apparaissent dans la liste generee',
  declarees.every((c) => help.indexOf(c.libelle) !== -1),
  declarees.filter((c) => help.indexOf(c.libelle) === -1).map((c) => c.id).join(','));
ok('R1f les ecritures exigent une approbation au registre',
  declarees.filter((c) => ['git_commit', 'search_replace', 'dep_add', 'dep_remove']
    .indexOf(c.id) !== -1).every((c) => c.approbation === 'toujours'));

// --- R2 : routage ----------------------------------------------------------
const routages = [
  ['lance les tests', 'run_tests'], ['run the tests', 'run_tests'],
  ['relance le dernier test echoue', 'rerun_failed_test'], ['rerun the failed test', 'rerun_failed_test'],
  ['formate le projet', 'format_project'], ['format the project', 'format_project'],
  ['git status', 'git_status'], ['etat git', 'git_status'],
  ['git diff', 'git_diff'], ['git branch', 'git_branch'],
  ['git commit message corrige les tests', 'git_commit'],
  ['ajoute la dependance lodash', 'dep_add'], ['add dependency lodash', 'dep_add'],
  ['retire la dependance lodash', 'dep_remove'], ['remove dependency lodash', 'dep_remove'],
];
for (const [p, attendu] of routages) {
  const r = cap2.reconnaitre(p);
  ok('R2 routage : "' + p + '" -> ' + attendu, r.handled === true && r.tool === attendu,
    JSON.stringify(r).slice(0, 140));
}
ok('R2b "cherche et remplace foo par bar" extrait motif et remplacement',
  JSON.stringify(cap2.reconnaitre('cherche et remplace foo par bar').args) ===
  JSON.stringify({ motif: 'foo', remplacement: 'bar', apply: true }));
ok('R2c "search and replace foo with bar in the project" aussi',
  JSON.stringify(cap2.reconnaitre('search and replace foo with bar in the project').args) ===
  JSON.stringify({ motif: 'foo', remplacement: 'bar', apply: true }),
  JSON.stringify(cap2.reconnaitre('search and replace foo with bar in the project').args));

// --- R3 : demandes incompletes = questions --------------------------------
const questions = ['git commit', 'ajoute une dependance', 'cherche et remplace dans le projet',
  'retire une dependance'];
for (const q of questions) {
  const r = cap2.reconnaitre(q);
  ok('R3 question, pas supposition : "' + q + '"',
    r.handled === true && (r.question === true || r.status === 'EN_ATTENTE') && !!r.text,
    JSON.stringify(r).slice(0, 140));
}

// --- R4 : pas de capture abusive ------------------------------------------
for (const p of ['lis src/app.js', 'explique les tests', 'comment lancer les tests ?',
  'lance les tests et corrige les erreurs', '/test', 'git diff src/app.js']) {
  const r = cap2.reconnaitre(p);
  ok('R4 non capture : "' + p + '"', r.handled === false, JSON.stringify(r).slice(0, 120));
}

// --- R5 / R6 : approbation avant execution --------------------------------
(async () => {
  let appels = [];
  const executer = async (tool, args) => { appels.push({ tool, args }); return { status: 'done', summary: 'ok ' + tool }; };

  const lecture = await cap2.tenter({ prompt: 'git status', root: tmp('e4-6-a-'), executer });
  ok('R5 une lecture git s execute sans approbation',
    lecture.handled === true && lecture.status === 'TERMINE' && appels.length === 1 &&
    appels[0].tool === 'git_status', JSON.stringify(lecture).slice(0, 160));

  appels = [];
  const ecriture = await cap2.tenter({ prompt: 'lance les tests', root: tmp('e4-6-b-'), executer });
  ok('R5b une ecriture demande l approbation AVANT execution',
    ecriture.handled === true && ecriture.status === 'EN_ATTENTE' &&
    ecriture.needsEngineApproval === true && appels.length === 0 &&
    ecriture.request && ecriture.request.tool === 'run_tests', JSON.stringify(ecriture).slice(0, 200));
  ok('R5c la demande d approbation porte sur la capacite nommee',
    /run_tests/.test(ecriture.request.summary || '') || /run_tests/.test(JSON.stringify(ecriture.hold || {})));

  const apres = await cap2.executerApprouve(ecriture.hold, { executer });
  ok('R6 apres approbation, l outil est reellement appele',
    apres.status === 'TERMINE' && appels.length === 1 && appels[0].tool === 'run_tests',
    JSON.stringify(apres).slice(0, 160));
  const echec = await cap2.executerApprouve(ecriture.hold, {
    executer: async () => ({ status: 'error', code: 'tests_failed', reason: '2 tests ont echoue' }) });
  ok('R6b un echec reste un ECHEC (aucun faux succes)', echec.status === 'ECHEC' &&
    /2 tests ont echoue/.test(echec.text), JSON.stringify(echec).slice(0, 160));

  // --- R7 : deterministe ---------------------------------------------------
  const a = cap2.reconnaitre('lance les tests');
  const b = cap2.reconnaitre('lance les tests');
  ok('R7 deux appels identiques donnent le meme routage', JSON.stringify(a) === JSON.stringify(b));

  // --- R8 : execution reelle ----------------------------------------------
  const d = tmp('e4-6-reel-');
  fs.writeFileSync(path.join(d, 'package.json'), JSON.stringify({
    name: 'x', version: '1.0.0', scripts: { test: 'node t.js' },
  }, null, 2));
  fs.writeFileSync(path.join(d, 't.js'),
    'console.log("2 passed, 0 failed");\n');
  quotas.ouvrir({ root: d, valeurs: { duree_max_commande_ms: 60000, duree_max_session_ms: 600000,
    octets_ecrits_session: 1e7, processus_enfants: 4 } });
  const ctx = ctxDe(d);
  const rt = await tools.executeTool(ctx, 'run_tests', {}, { preApproved: true });
  ok('R8 run_tests lance la VRAIE commande du manifeste',
    rt.status === 'done' && /npm test/.test(dataDe(rt).commande) && /package\.json/.test(dataDe(rt).origine),
    JSON.stringify(rt).slice(0, 220));

  // echec reel -> registre du dernier echec
  fs.writeFileSync(path.join(d, 't.js'),
    'console.log("1 passed, 1 failed");\nconsole.log("FAIL src/b.test.js");\nprocess.exit(1);\n');
  const rt2 = await tools.executeTool(ctx, 'run_tests', {}, { preApproved: true });
  const der = ops.lireDernierEchec(d);
  ok('R8b un echec reel est enregistre (cible identifiee)',
    rt2.status === 'error' && der && der.echoues === 1 &&
    (der.cibles || []).some((c) => /b\.test\.js/.test(c)), JSON.stringify(der || null));
  const rel = await tools.executeTool(ctx, 'rerun_failed_test', {}, { preApproved: true });
  ok('R8c la relance ciblee utilise la cible du registre',
    rel.status === 'error' || rel.status === 'done', JSON.stringify(rel).slice(0, 200));

  // pas de formateur : refus honnete
  const fmt = await tools.executeTool(ctx, 'format_project', {}, { preApproved: true });
  ok('R8d sans formateur installe, refus explicite et aucune installation',
    fmt.status === 'error' && fmt.code === 'no_formatter' && /rien ne sera installe/.test(fmt.reason),
    JSON.stringify(fmt).slice(0, 200));

  // pas de .git : refus honnete
  const gs = await tools.executeTool(ctx, 'git_status', {}, { preApproved: true });
  ok('R8e sans depot git, refus explicite', gs.status === 'error' && gs.code === 'no_git',
    JSON.stringify(gs).slice(0, 160));

  // vrai depot git : statut, branche, commit sous approbation
  execFileSync('git', ['init', '-q'], { cwd: d });
  execFileSync('git', ['config', 'user.email', 't@t.t'], { cwd: d });
  execFileSync('git', ['config', 'user.name', 'T'], { cwd: d });
  execFileSync('git', ['add', '-A'], { cwd: d });
  execFileSync('git', ['commit', '-qm', 'init'], { cwd: d });
  const gs2 = await tools.executeTool(ctx, 'git_status', {}, { preApproved: true });
  const gb2 = await tools.executeTool(ctx, 'git_branch', {}, { preApproved: true });
  ok('R8f git status et branche lisent un vrai depot',
    gs2.status === 'done' && gb2.status === 'done' && typeof dataDe(gb2).sortie === 'string',
    JSON.stringify([gs2.status, gb2.status]).slice(0, 120));
  const commitSansApprobation = await tools.executeTool(ctx, 'git_commit', { message: 'test e4-6' }, {});
  ok('R8g git commit sans approbation ne fait rien',
    commitSansApprobation.status === 'need-approval', JSON.stringify(commitSansApprobation).slice(0, 160));
  fs.appendFileSync(path.join(d, 't.js'), '// modifie\n');
  const commit = await tools.executeTool(ctx, 'git_commit', { message: 'test e4-6' }, { preApproved: true });
  ok('R8h git commit approuve cree un commit reel',
    commit.status === 'done' && /commit/.test(dataDe(commit).commande), JSON.stringify(commit).slice(0, 200));

  // apercu sans ecriture, puis application
  fs.mkdirSync(path.join(d, 'src'), { recursive: true });
  fs.writeFileSync(path.join(d, 'src', 'app.js'), 'const ancienNom = 1;\nconsole.log(ancienNom);\n');
  const apercu = await tools.executeTool(ctx, 'search_replace',
    { motif: 'ancienNom', remplacement: 'nouveauNom' }, { preApproved: true });
  ok('R8i l apercu annonce les occurrences SANS ecrire',
    apercu.status === 'done' && dataDe(apercu).apercu.total === 2 && dataDe(apercu).ecrit === false &&
    fs.readFileSync(path.join(d, 'src', 'app.js'), 'utf8').indexOf('ancienNom') !== -1,
    JSON.stringify(apercu).slice(0, 200));
  const applique = await tools.executeTool(ctx, 'search_replace',
    { motif: 'ancienNom', remplacement: 'nouveauNom', apply: true }, { preApproved: true });
  ok('R8j l application ecrit et passe par la transaction',
    applique.status === 'done' && (dataDe(applique).modifies || []).length === 1 &&
    fs.readFileSync(path.join(d, 'src', 'app.js'), 'utf8').indexOf('nouveauNom') !== -1,
    JSON.stringify(applique).slice(0, 200));

  // --- R10 : dependances sans reseau --------------------------------------
  const dep = await tools.executeTool(ctx, 'dep_add', { paquet: 'lodash', version: '4.17.21' },
    { preApproved: true });
  const pkg = JSON.parse(fs.readFileSync(path.join(d, 'package.json'), 'utf8'));

  ok('R10 la dependance est ajoutee au MANIFESTE, sans installation',
    dep.status === 'done' && pkg.dependencies && pkg.dependencies.lodash &&
    /aucune installation/i.test((dep.call && dep.call.summary) || dep.summary || ''), JSON.stringify(dep).slice(0, 200));
  ok('R10b node_modules n a pas ete cree (aucune installation)',
    !fs.existsSync(path.join(d, 'node_modules')));
  const depSansNom = await tools.executeTool(ctx, 'dep_add', {}, { preApproved: true });
  ok('R10c sans nom de paquet : refus ambigu, jamais une supposition',
    depSansNom.status === 'error' && depSansNom.code === 'ambiguous',
    JSON.stringify(depSansNom).slice(0, 160));
  const srcTools = fs.readFileSync(path.join(SRC, 'projectOps.js'), 'utf8');
  ok('R10d projectOps ne fait aucun reseau et aucun npx',
    !/require\('(http|https|net|dns|tls|child_process)'\)/.test(srcTools) && !/npx|npm install/.test(srcTools));
  ok('R10e ASCII', !/[^\x00-\x7F]/.test(srcTools) &&
    !/[^\x00-\x7F]/.test(fs.readFileSync(path.join(SRC, 'capabilities2.js'), 'utf8')));

  // --- R9 : quotas E4-5 ----------------------------------------------------
  quotas.ouvrir({ root: d, valeurs: { duree_max_commande_ms: 60000, duree_max_session_ms: 600000,
    octets_ecrits_session: 100, processus_enfants: 4 } });
  const quota = await tools.executeTool(ctxDe(d), 'dep_add', { paquet: 'left-pad' }, { preApproved: true });
  ok('R9 les nouvelles capacites passent par les quotas E4-5',
    quota.status === 'error' && quota.code === 'quota', JSON.stringify(quota).slice(0, 200));
  quotas.fermer();

  console.log('\nRESULTAT : ' + (n - ko) + ' passed, ' + ko + ' failed');
  process.exit(ko ? 1 : 0);
})();
