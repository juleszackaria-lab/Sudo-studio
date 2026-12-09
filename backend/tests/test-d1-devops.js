// D1 - DevOps REEL : moteur d'execution, plans/approbations, Docker, Dockerfile,
// Kubernetes, deploiement opt-in, pipelines. Aucun vrai Docker requis : des
// faux executables "docker" et "kubectl" sont places dans le PATH pour prouver
// la logique (arguments, journal, audit, annulation, refus). L'execution sur un
// vrai Docker est NON PROUVEE ici (voir scripts/devops-recette.ps1).
// ASCII only.
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { execFileSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..', '..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'd1-'));
const HOME = path.join(TMP, 'home');
const BIN = path.join(TMP, 'bin');
const PROJ = path.join(TMP, 'projet');
fs.mkdirSync(HOME, { recursive: true });
fs.mkdirSync(BIN, { recursive: true });
fs.mkdirSync(PROJ, { recursive: true });
// projet Node minimal : la stack est detectee sur le disque, pas inventee
fs.writeFileSync(path.join(PROJ, 'package.json'), JSON.stringify({ name: 'demo', dependencies: {} }), 'utf8');

process.env.SUDO_STUDIO_HOME = HOME;
process.env.PATH = BIN + path.delimiter + process.env.PATH;

let pass = 0;
const fails = [];
function check(name, fn) {
  try {
    const r = fn();
    if (r === false) throw new Error('assertion fausse');
    console.log('ok - ' + name);
    pass += 1;
  } catch (e) {
    console.log('FAIL - ' + name + ' : ' + (e && e.message ? e.message : e));
    fails.push(name);
  }
}
function eq(a, b, msg) {
  if (JSON.stringify(a) !== JSON.stringify(b)) {
    throw new Error((msg || 'egalite') + ' : attendu ' + JSON.stringify(b) + ', recu ' + JSON.stringify(a));
  }
}
async function checkAsync(name, fnAsync) {
  try {
    const r = await fnAsync();
    if (r === false) throw new Error('assertion fausse');
    console.log('ok - ' + name);
    pass += 1;
  } catch (e) {
    console.log('FAIL - ' + name + ' : ' + (e && e.message ? e.message : e));
    fails.push(name);
  }
}

// --------------------------------------------------------------- faux outils
// Un faux "docker" POSIX qui journalise ses arguments et simule les commandes.
const FAKE_DOCKER = [
  '#!/bin/sh',
  'printf "%s\\n" "$*" >> "$FAKE_LOG"',
  'case "$1" in',
  '  --version) echo "Docker version 27.0.0-fake, build deadbeef"; exit 0;;',
  '  envdump) env | sort; exit 0;;',
  '  sleep-test) sleep 30; exit 0;;',
  '  build) echo "Step 1/5 : FROM node:20"; echo "Successfully built abc123";',
  '         echo "taille avant 12000000" ; exit 0;;',
  '  images) printf "mon-app\\tlatest\\tabc123\\t120MB\\n"; exit 0;;',
  '  ps) printf "mon-conteneur\\tmon-app\\tUp 2 minutes\\t0.0.0.0:8099->80/tcp\\n"; exit 0;;',
  '  logs) echo "ligne de journal 1"; echo "ligne de journal 2"; exit 0;;',
  '  stats) printf "mon-conteneur\\t0.5%%\\t12MiB / 512MiB\\n"; exit 0;;',
  '  inspect|image) echo "12345678"; exit 0;;',
  '  run) echo "0123456789abcdef"; exit 0;;',
  '  stop) echo "$2"; exit 0;;',
  '  rm) echo "$2"; exit 0;;',
  '  compose) echo "services:"; echo "  app:"; exit 0;;',
  '  fail-test) echo "erreur simulee" 1>&2; exit 3;;',
  'esac',
  'echo "commande non simulee : $*" 1>&2; exit 64',
  '',
].join('\n');

const FAKE_KUBECTL = [
  '#!/bin/sh',
  'printf "%s\\n" "$*" >> "$FAKE_LOG"',
  'case "$1 $2" in',
  '  "config get-contexts") printf "kind-dev\\nprod-paris\\n"; exit 0;;',
  '  "config current-context") echo "kind-dev"; exit 0;;',
  '  "diff -f") echo "--- live"; echo "+++ local"; echo "- replicas: 1"; echo "+ replicas: 2"; exit 1;;',
  '  "apply --dry-run=server") echo "deployment.apps/app configured (dry run)"; exit 0;;',
  '  "apply -f") echo "deployment.apps/app configured"; exit 0;;',
  '  "rollout status") echo "deployment \\"app\\" successfully rolled out"; exit 0;;',
  '  "rollout undo") echo "deployment.apps/app rolled back"; exit 0;;',
  '  "logs deployment/app") echo "log k8s 1"; exit 0;;',
  'esac',
  'echo "commande non simulee : $*" 1>&2; exit 64',
  '',
].join('\n');

const POSIX = process.platform !== 'win32';
const FAKE_LOG = path.join(TMP, 'appels.log');
process.env.FAKE_LOG = FAKE_LOG;
if (POSIX) {
  fs.writeFileSync(path.join(BIN, 'docker'), FAKE_DOCKER, { mode: 0o755 });
  fs.writeFileSync(path.join(BIN, 'kubectl'), FAKE_KUBECTL, { mode: 0o755 });
  fs.writeFileSync(FAKE_LOG, '');
}

const runner = require(path.join(ROOT, 'backend', 'devops', 'runner.js'));
const plans = require(path.join(ROOT, 'backend', 'devops', 'plans.js'));
const docker = require(path.join(ROOT, 'backend', 'devops', 'docker.js'));
const dockerfile = require(path.join(ROOT, 'backend', 'devops', 'dockerfile.js'));
const k8s = require(path.join(ROOT, 'backend', 'devops', 'k8s.js'));
const deploy = require(path.join(ROOT, 'backend', 'devops', 'deploy.js'));
const pipeline = require(path.join(ROOT, 'backend', 'devops', 'pipeline.js'));
const pcTools = require(path.join(ROOT, 'backend', 'utils', 'pcTools.js'));

function appels() {
  try { return fs.readFileSync(FAKE_LOG, 'utf8').trim().split('\n').filter(Boolean); } catch (_) { return []; }
}
function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

(async () => {
  console.log('D1 DevOps : tests (faux docker/kubectl, ' + process.platform + ')');

  // ---------------------------------------------------------------- A outils
  await checkAsync('A1 detection partagee : docker present via le PATH', async () => {
    pcTools.clearCache();
    const d = await pcTools.detect('docker', { fresh: true });
    eq(d.present, true, 'present');
    eq(/fake/.test(d.version || ''), true, 'version lue');
  });
  await checkAsync('A2 docker compose detecte (sonde compose version)', async () => {
    const c = await pcTools.detect('dockerCompose', { fresh: true });
    eq(c.present, true, 'compose present');
  });
  await checkAsync('A3 outil absent : honnete, pas d exception', async () => {
    // Temoin : un nom d outil qui n existe sur AUCUNE machine (le runner CI a
    // un vrai helm installe, ce qui rendait ce controle faux negatif).
    const h = await pcTools.detect('sudo-outil-absent-e4b', { fresh: true });
    eq(h.present, false, 'temoin absent');
    eq(typeof h.reason, 'string', 'raison fournie');
    // helm : present ou absent selon la machine, mais jamais d exception et
    // jamais une version inventee quand il est absent.
    const helm = await pcTools.detect('helm', { fresh: true });
    eq(typeof helm.present, 'boolean', 'helm tranche');
    if (helm.present === false) eq(typeof helm.reason, 'string', 'raison fournie quand absent');
    else eq(helm.version === undefined || typeof helm.version === 'string', true,
      'version lue ou absente, jamais inventee');
  });

  // ---------------------------------------------------------------- B runner
  await checkAsync('B1 execution reelle d une commande autorisee + journal + audit', async () => {
    fs.writeFileSync(FAKE_LOG, '');
    const r = await runner.run({ tool: 'docker', args: ['images'], cwd: PROJ, user: 'tests', action: 'docker.images' });
    eq(r.ok, true, 'ok');
    eq(r.exitCode, 0, 'code 0');
    eq(/mon-app/.test(r.stdout), true, 'sortie reelle');
    const meta = JSON.parse(fs.readFileSync(path.join(r.journalDir, 'meta.json'), 'utf8'));
    eq(meta.exit_code, 0, 'meta exit_code');
    eq(fs.existsSync(path.join(r.journalDir, 'stdout.log')), true, 'stdout.log');
    const audit = runner.readAudit(10);
    eq(audit.length > 0, true, 'audit non vide');
    eq(audit[audit.length - 1].user, 'tests', 'audit user');
  });

  await checkAsync('B2 aucun shell : un argument piege reste UN argument', async () => {
    fs.writeFileSync(FAKE_LOG, '');
    const piege = '; touch ' + path.join(TMP, 'pwned') + ' ; $(touch ' + path.join(TMP, 'pwned2') + ')';
    const r = await runner.run({ tool: 'docker', args: ['images', piege], cwd: PROJ, user: 'tests', action: 'injection' });
    eq(r.ok, true, 'commande acceptee');
    eq(fs.existsSync(path.join(TMP, 'pwned')), false, 'aucun fichier cree par ;');
    eq(fs.existsSync(path.join(TMP, 'pwned2')), false, 'aucune substitution $( )');
    eq(appels().some((l) => l.indexOf(piege) !== -1), true, 'argument transmis litteralement');
  });

  await checkAsync('B3 environnement assaini : un secret du backend ne part pas au processus fils', async () => {
    process.env.JWT_SECRET = 'secret-tres-long-a-ne-jamais-transmettre';
    process.env.GITHUB_TOKEN = 'ghp_faux_jeton_de_test_0123456789';
    const r = await runner.run({ tool: 'docker', args: ['envdump'], cwd: PROJ, user: 'tests', action: 'envdump' });
    eq(r.stdout.includes('secret-tres-long-a-ne-jamais-transmettre'), false, 'JWT_SECRET absent');
    eq(r.stdout.includes('ghp_faux_jeton_de_test_0123456789'), false, 'GITHUB_TOKEN absent');
    delete process.env.JWT_SECRET; delete process.env.GITHUB_TOKEN;
  });

  await check('B4 masquage des secrets dans la sortie et les journaux', () => {
    eq(runner.masquer('--password=hunter2 --token abc'), '--password=*** --token ***', 'masque options');
    eq(runner.masquer('Authorization: Bearer abcdef'), 'Authorization: Bearer ***', 'masque header');
    eq(runner.masquer('MON_API_KEY=xyz'), 'MON_API_KEY=***', 'masque variable');
  });

  await checkAsync('B5 refus : outil non autorise / arguments non tableau / dossier absent', async () => {
    const w = await runner.validateBinary('bash');
    eq(w.ok, false, 'bash refuse');
    const a = runner.validateArgs('rm -rf /');
    eq(a.ok, false, 'chaine refusee');
    const c = runner.resolveCwd(path.join(TMP, 'nexiste-pas'));
    eq(c.ok, false, 'cwd absent refuse');
    const r = await runner.run({ tool: 'bash', args: ['-c', 'echo x'], cwd: PROJ });
    eq(r.refused, true, 'run refuse');
  });

  await checkAsync('B6 sortie d erreur et code non nul : rapportes tels quels', async () => {
    const r = await runner.run({ tool: 'docker', args: ['fail-test'], cwd: PROJ, user: 'tests', action: 'fail' });
    eq(r.ok, false, 'ok=false');
    eq(r.exitCode, 3, 'code 3');
    eq(/erreur simulee/.test(r.stderr), true, 'stderr reel');
  });

  await checkAsync('B7 delai maximum respecte', async () => {
    const debut = Date.now();
    const r = await runner.run({ tool: 'docker', args: ['sleep-test'], cwd: PROJ, timeoutMs: 700, action: 'timeout' });
    const duree = Date.now() - debut;
    eq(r.ok, false, 'non ok');
    eq(duree < 6000, true, 'rendu la main en ' + duree + ' ms');
  });

  await checkAsync('B8 annulation d un run en cours', async () => {
    const p = runner.run({ tool: 'docker', args: ['sleep-test'], cwd: PROJ, timeoutMs: 60000, action: 'cancel' });
    await sleep(400);
    const list = runner.listRuns(5);
    const running = list.find((x) => x.action === 'cancel') || null;
    eq(!!running, true, 'run visible dans la liste');
    const c = runner.cancel(running.id, 'tests');
    eq(c.ok, true, 'annulation acceptee');
    const r = await p;
    eq(r.ok, false, 'run annule non ok');
  });

  // ---------------------------------------------------------------- C plans
  await check('C1 plan : jeton unique, expire, empreinte liee', () => {
    const p = plans.create({ action: 'docker.stop', tool: 'docker', args: ['stop', 'x'], cwd: PROJ, user: 'tests' });
    eq(typeof p.plan_id, 'string', 'plan id');
    eq(p.single_use, true, 'usage unique annonce');
    const bad = plans.consume(p.plan_id, 'mauvais-jeton');
    eq(bad.ok, false, 'mauvais jeton refuse');
    const ok = plans.consume(p.plan_id, p.approval_token);
    eq(ok.ok, true, 'jeton valide accepte');
    const rejeu = plans.consume(p.plan_id, p.approval_token);
    eq(rejeu.ok, false, 'rejeu refuse');
    eq(rejeu.code, 'unknown_plan', 'plan consomme');
  });
  await check('C2 plan : empreinte differente refusee', () => {
    const p = plans.create({ action: 'docker.stop', tool: 'docker', args: ['stop', 'x'], cwd: PROJ });
    const r = plans.consume(p.plan_id, p.approval_token, 'empreinte-differente');
    eq(r.ok, false, 'empreinte differente refusee');
  });
  await check('C3 plan : expiration', () => {
    const p = plans.create({ action: 'x', tool: 'docker', args: ['ps'], cwd: PROJ, ttlMs: 10000 });
    const stored = plans._plans.get(p.plan_id);
    stored.expires_at_ms = Date.now() - 1;
    const r = plans.consume(p.plan_id, p.approval_token);
    eq(r.ok, false, 'expire refuse');
    eq(r.code, 'expired', 'code expired');
  });

  // ---------------------------------------------------------------- D docker
  await check('D1 Docker : tag d image invalide refuse', () => {
    fs.writeFileSync(path.join(PROJ, 'Dockerfile'), 'FROM node:20\n', 'utf8');
    eq(docker.planBuild({ cwd: PROJ, tag: 'Mon Image!' }).ok, false, 'tag invalide');
    eq(docker.planBuild({ cwd: PROJ, tag: 'mon-app:1.0' }).ok, true, 'tag valide');
  });
  await check('D2 Docker : options interdites refusees', () => {
    eq(docker.refuseFlags(['run', '--privileged', 'img']).code, 'forbidden_flag', 'privileged');
    eq(docker.refuseFlags(['run', '--net=host', 'img']).ok, false, 'net host');
    eq(docker.refuseFlags(['run', '--pid=host', 'img']).ok, false, 'pid host');
  });
  await check('D3 Docker : montage hors du projet refuse, sauf confirmation explicite', () => {
    const hors = process.platform === 'win32' ? 'C:\\Windows' : '/etc';
    const sans = docker.planRun({ cwd: PROJ, image: 'mon-app:1.0', volumes: [hors + ':/data'] });
    eq(sans.ok, false, 'refuse sans confirmation');
    eq(sans.code, 'outside_project', 'code outside_project');
    const avec = docker.planRun({ cwd: PROJ, image: 'mon-app:1.0', volumes: [hors + ':/data'], confirmOutside: true });
    eq(avec.ok, true, 'accepte avec confirmation');
    eq(avec.plan.extra.outside_mount, true, 'montage signale dans le plan');
  });
  await check('D4 Docker : secret en argument refuse, nom et port invalides refuses', () => {
    const s = docker.planRun({ cwd: PROJ, image: 'mon-app:1.0', env: { API_TOKEN: 'abc' } });
    eq(s.ok, false, 'secret refuse');
    eq(s.code, 'secret_in_args', 'code secret');
    eq(docker.planRun({ cwd: PROJ, image: 'mon-app:1.0', name: 'nom avec espace' }).ok, false, 'nom invalide');
    eq(docker.planRun({ cwd: PROJ, image: 'mon-app:1.0', ports: ['70000:80'] }).ok, false, 'port invalide');
    eq(docker.planRun({ cwd: PROJ, image: 'mon-app:1.0', env: { NODE_ENV: 'production' } }).ok, true, 'env normal accepte');
  });
  await check('D5 Docker : le plan affiche la commande exacte (args tableau, sans shell)', () => {
    const p = docker.planRun({ cwd: PROJ, image: 'mon-app:1.0', name: 'app-1', ports: ['8099:80'],
      volumes: [path.join(PROJ, 'data') + ':/data'], env: { NODE_ENV: 'production' } });
    eq(p.ok, true, 'plan ok');
    eq(Array.isArray(p.plan.args), true, 'args tableau');
    eq(p.plan.args.join(' '), 'run -d --name app-1 -p 8099:80 -v ' + path.join(PROJ, 'data') +
      ':/data -e NODE_ENV=production mon-app:1.0', 'commande exacte');
    eq(p.plan.ports, ['8099:80'], 'ports listes');
    eq(p.plan.env_keys, ['NODE_ENV'], 'cles env listees');
  });
  await checkAsync('D6 Docker : lecture reelle (images, ps, logs, stats) via le moteur', async () => {
    const i = await docker.images(PROJ);
    eq(i.ok, true, 'images');
    eq(/mon-app/.test(i.stdout), true, 'contenu images');
    const p = await docker.ps(PROJ);
    eq(/mon-conteneur/.test(p.stdout), true, 'contenu ps');
    const l = await docker.logs(PROJ, 'mon-conteneur', 10);
    eq(/ligne de journal/.test(l.stdout), true, 'logs');
    const s = await docker.stats(PROJ);
    eq(/0.5%/.test(s.stdout), true, 'stats');
  });
  await checkAsync('D7 Docker : un plan approuve puis execute passe vraiment par le moteur', async () => {
    fs.writeFileSync(FAKE_LOG, '');
    plans.clear();
    const built = docker.planBuild({ cwd: PROJ, tag: 'mon-app:1.0' });
    const plan = plans.create(Object.assign({}, built.plan, { user: 'tests' }));
    const c = plans.consume(plan.plan_id, plan.approval_token);
    eq(c.ok, true, 'approbation consommee');
    const r = await runner.run({ tool: c.plan.tool, args: c.plan.args, cwd: c.plan.cwd,
      user: 'tests', action: c.plan.action, planId: c.plan.plan_id });
    eq(r.ok, true, 'build execute');
    eq(appels().some((l) => l.indexOf('build -t mon-app:1.0 .') === 0), true, 'commande reelle lancee');
  });

  // ---------------------------------------------------------------- E dockerfile
  await check('E1 Dockerfile : analyse deterministe (regles reelles)', () => {
    const contenu = [
      'FROM node:latest',
      'WORKDIR /app',
      'COPY . .',
      'RUN npm install',
      'ENV API_TOKEN=abc123',
      'CMD ["node","server.js"]',
    ].join('\n');
    const a = dockerfile.analyze(contenu, { hasDockerignore: false });
    const ids = a.findings.map((f) => f.id);
    for (const attendu of ['base-latest', 'cache-order', 'root-user', 'no-dockerignore',
      'no-healthcheck', 'secret-in-build', 'npm-install', 'single-stage']) {
      eq(ids.indexOf(attendu) !== -1, true, 'constat ' + attendu);
    }
    eq(a.findings.find((f) => f.id === 'secret-in-build').severity, 'error', 'secret = erreur');
    eq(a.score < 100, true, 'score penalise');
  });
  await check('E2 Dockerfile : proposition + diff (aucune ecriture)', () => {
    const contenu = 'FROM node:latest\nWORKDIR /app\nCOPY . .\nRUN npm install\nCMD ["node","server.js"]\n';
    const p = dockerfile.propose(PROJ, contenu);
    eq(p.ok, true, 'proposition ok');
    eq(p.stack, 'node', 'stack node');
    eq(/^\+ /m.test(p.diff), true, 'lignes ajoutees dans le diff');
    eq(/^\- /m.test(p.diff), true, 'lignes retirees dans le diff');
    eq(p.stats.added > 0, true, 'statistiques');
    eq(/USER app/.test(p.candidate), true, 'utilisateur non root propose');
    eq(/aucune taille|taille n est affirmee/i.test(p.note + ' ' + p.candidate) || /pas une optimisation mesuree/.test(p.note),
      true, 'la taille n est pas affirmee');
    eq(fs.existsSync(path.join(PROJ, 'Dockerfile.proposed')), false, 'rien ecrit a la racine');
  });
  await checkAsync('E3 Dockerfile : mesure honnete quand Docker est absent', async () => {
    const ancien = process.env.PATH;
    // PATH reduit a un dossier VIDE : plus aucun docker (le runner CI en a un
    // vrai, retirer seulement le dossier de faux binaires ne suffisait pas).
    const vide = fs.mkdtempSync(path.join(os.tmpdir(), 'd1-sans-docker-'));
    process.env.PATH = vide;
    pcTools.clearCache();
    const m = await dockerfile.measure({ cwd: PROJ, tag: 'mesure:1' });
    process.env.PATH = ancien;
    pcTools.clearCache();
    eq(m.measured, false, 'non mesure');
    eq(/Docker absent/.test(m.error), true, 'raison donnee');
  });

  // ---------------------------------------------------------------- F kubernetes
  const MANIFESTE = path.join(PROJ, 'k8s.yaml');
  fs.writeFileSync(MANIFESTE, 'apiVersion: apps/v1\nkind: Deployment\nmetadata:\n  name: app\n', 'utf8');
  await checkAsync('F1 kubectl : contextes lus et liste blanche respectee', async () => {
    process.env.SUDO_K8S_CONTEXTS = 'kind-dev';
    const c = await k8s.contexts(PROJ);
    eq(c.ok, true, 'contextes');
    eq(c.contexts.map((x) => x.name), ['kind-dev', 'prod-paris'], 'liste reelle');
    eq(c.contexts.find((x) => x.name === 'kind-dev').allowed, true, 'dev autorise');
    eq(c.contexts.find((x) => x.name === 'prod-paris').allowed, false, 'prod hors liste');
  });
  await check('F2 kubectl : contexte non autorise refuse, production exige le nom', () => {
    process.env.SUDO_K8S_CONTEXTS = 'kind-dev,prod-paris';
    const refus = k8s.planApply({ cwd: PROJ, file: MANIFESTE, context: 'autre-cluster' });
    eq(refus.ok, false, 'contexte hors liste refuse');
    const prodSans = k8s.planApply({ cwd: PROJ, file: MANIFESTE, context: 'prod-paris' });
    eq(prodSans.code, 'confirm_required', 'confirmation exigee en production');
    const prodAvec = k8s.planApply({ cwd: PROJ, file: MANIFESTE, context: 'prod-paris', confirm: 'prod-paris' });
    eq(prodAvec.ok, true, 'accepte apres confirmation');
    eq(prodAvec.plan.extra.production, true, 'production signalee dans le plan');
    const dev = k8s.planApply({ cwd: PROJ, file: MANIFESTE, context: 'kind-dev' });
    eq(dev.ok, true, 'dev accepte sans confirmation');
  });
  await check('F3 kubectl : manifeste hors du projet refuse', () => {
    const dehors = path.join(TMP, 'ailleurs.yaml');
    fs.writeFileSync(dehors, 'kind: Pod\n');
    eq(k8s.planApply({ cwd: PROJ, file: dehors, context: 'kind-dev' }).ok, false, 'hors projet refuse');
  });
  await checkAsync('F4 kubectl : diff et dry-run ne modifient rien', async () => {
    process.env.SUDO_K8S_CONTEXTS = 'kind-dev';
    const d = await k8s.diff({ cwd: PROJ, file: MANIFESTE, context: 'kind-dev' });
    eq(d.ok, true, 'diff lisible');
    eq(d.differences, true, 'differences signalees');
    const dr = await k8s.dryRun({ cwd: PROJ, file: MANIFESTE, context: 'kind-dev' });
    eq(dr.ok, true, 'dry run ok');
    eq(dr.applied, false, 'applied=false');
  });

  // ---------------------------------------------------------------- G deploiement
  const TARGETS = path.join(HOME, 'devops', 'targets.json');
  const NETPOL = path.join(HOME, 'net_policy.json');
  fs.mkdirSync(path.dirname(TARGETS), { recursive: true });

  // petit serveur de sante local
  let healthStatus = 200;
  const srv = http.createServer((req, res) => { res.writeHead(healthStatus); res.end('ok'); });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const HPORT = srv.address().port;

  const ecrireTargets = (extra) => {
    fs.writeFileSync(TARGETS, JSON.stringify({
      targets: [Object.assign({
        id: 'local',
        label: 'Docker local',
        kind: 'docker',
        health: 'http://127.0.0.1:' + HPORT + '/health',
        deploy: { tool: 'docker', args: ['run', '-d', '--name', 'app-deploy', 'mon-app:1.0'] },
        rollback: { tool: 'docker', args: ['rm', '-f', 'app-deploy'] },
      }, extra || {})],
    }, null, 1), 'utf8');
  };

  await check('G1 deploiement : refuse sans politique administrateur', () => {
    ecrireTargets();
    if (fs.existsSync(NETPOL)) fs.unlinkSync(NETPOL);
    const p = deploy.plan({ cwd: PROJ, targetId: 'local' });
    eq(p.ok, false, 'refuse');
    eq(p.code, 'net_policy_refused', 'code politique');
  });
  await check('G2 deploiement : refuse sans cible declaree', () => {
    fs.writeFileSync(NETPOL, JSON.stringify({ deployAllowed: true }), 'utf8');
    const p = deploy.plan({ cwd: PROJ, targetId: 'inconnue' });
    eq(p.ok, false, 'cible inconnue refusee');
  });
  await check('G3 deploiement : plan complet (commande, sante, retour arriere)', () => {
    ecrireTargets();
    const p = deploy.plan({ cwd: PROJ, targetId: 'local' });
    eq(p.ok, true, 'plan ok');
    eq(p.plan.args.join(' '), 'run -d --name app-deploy mon-app:1.0', 'commande exacte');
    eq(p.plan.extra.has_rollback, true, 'retour arriere visible');
    eq(/controle de sante/.test(p.plan.summary), true, 'sante annoncee');
    eq(p.plan.extra.net_policy, NETPOL, 'politique citee');
  });
  await checkAsync('G4 deploiement execute + controle de sante reel', async () => {
    healthStatus = 200;
    const p = deploy.plan({ cwd: PROJ, targetId: 'local' });
    const r = await deploy.execute(p.plan, { user: 'tests', cwd: PROJ });
    eq(r.ok, true, 'deploye');
    eq(r.deployed, true, 'deployed=true');
    eq(r.health.ok, true, 'sante ok');
  });
  await checkAsync('G5 sante en echec : retour arriere automatique execute', async () => {
    healthStatus = 500;
    fs.writeFileSync(FAKE_LOG, '');
    const p = deploy.plan({ cwd: PROJ, targetId: 'local' });
    const r = await deploy.execute(p.plan, { user: 'tests', cwd: PROJ, });
    eq(r.ok, false, 'resultat global en echec');
    eq(r.health_failed, true, 'sante en echec signalee');
    eq(r.rollback.executed, true, 'retour arriere execute');
    eq(appels().some((l) => l.indexOf('rm -f app-deploy') === 0), true, 'commande de retour arriere lancee');
    healthStatus = 200;
  });
  await checkAsync('G6 mode etanche : cible locale acceptee, cible distante refusee', async () => {
    process.env.SUDO_SEALED_MODE = '1';
    // _setStateDir remet le cache interne a zero : sans cela, isSealed()
    // rendrait la valeur deja lue plus tot dans ce test (etanche=false).
    const ng = require(path.join(ROOT, 'backend', 'utils', 'netGuard.js'));
    ng._setStateDir(path.join(TMP, 'sealed-state'));
    ecrireTargets();
    const local = deploy.plan({ cwd: PROJ, targetId: 'local' });
    eq(local.ok, true, 'cible locale acceptee en etanche');
    ecrireTargets({ id: 'vps', kind: 'compose-ssh', host: '10.20.30.40',
      health: 'http://10.20.30.40/health' });
    const distant = deploy.plan({ cwd: PROJ, targetId: 'vps' });
    eq(distant.ok, false, 'cible distante refusee en etanche');
    eq(distant.code, 'sealed_refused', 'code etanche');
    delete process.env.SUDO_SEALED_MODE;
    ng._setStateDir(path.join(TMP, 'etat-normal'));
  });

  // ---------------------------------------------------------------- H pipelines
  await check('H1 pipeline : stack detectee sur le disque', () => {
    fs.writeFileSync(path.join(PROJ, 'package.json'), JSON.stringify({ name: 'demo', dependencies: {} }), 'utf8');
    const s = pipeline.detectStack(PROJ);
    eq(s.type, 'node', 'node detecte');
  });
  await checkAsync('H2 pipeline : generation validee, jamais presentee comme executee', async () => {
    const g = await pipeline.generate({ cwd: PROJ, platform: 'github' });
    eq(g.ok, true, 'pipeline valide');
    eq(g.validation.errors.length, 0, 'aucune erreur');
    eq(/n a PAS ete execute/.test(g.note), true, 'note honnete');
    eq(g.filename, '.github/workflows/ci.yml', 'nom de fichier');
  });
  await check('H3 pipeline : la validation attrape une tabulation et une cle dupliquee', () => {
    const mauvais = 'name: CI\non:\n\tpush:\njobs:\njobs:\n  build:\n    runs-on: ubuntu-latest\n';
    const v = pipeline.validateText(mauvais, 'github');
    eq(v.ok, false, 'invalide detecte');
    eq(v.errors.some((e) => /tabulation/.test(e)), true, 'tabulation signalee');
    eq(v.errors.some((e) => /dupliquee/.test(e)), true, 'cle dupliquee signalee');
  });

  // ---------------------------------------------------------------- I cablage
  await check('I1 routes : edition unique, CI/CD garde, execution apres approbation', () => {
    const t = fs.readFileSync(path.join(ROOT, 'backend', 'routes', 'devops.routes.js'), 'utf8');
    eq((t.match(/requireFeature\('devops'\)/g) || []).length, 1, 'un seul point de passage edition');
    eq(t.includes("guardFeature('cicd')"), true, 'cicd garde');
    eq(t.includes("'/api/devops/execute'"), true, 'route execute');
    eq(t.includes('plans.consume'), true, 'approbation consommee');
    eq(t.includes('runner.run'), true, 'execution par le moteur');
    for (const mort of ["'/simulate'", "'/metrics'", "'/deployments'"]) {
      eq(t.includes(mort), false, 'route factice absente ' + mort);
    }
  });
  await check('I2 registre des capacites : les operations DevOps sont declarees (moteur)', () => {
    const reg = fs.readFileSync(path.join(ROOT, 'sudo-agent', 'src', 'capabilityRegistry.js'), 'utf8');
    for (const phrase of ['construis l image docker', 'lance docker compose', 'arrete les conteneurs',
      'montre les logs', 'deploie sur', 'annule le deploiement']) {
      eq(reg.toLowerCase().includes(phrase), true, 'phrase declaree : ' + phrase);
    }
  });
  await check('I3 paquet : le dossier devops est embarque dans backend.exe', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'backend', 'package.json'), 'utf8'));
    eq((pkg.pkg.scripts || []).includes('devops/**/*.js'), true, 'devops/**/*.js declare');
  });

  srv.close();
  console.log('');
  console.log('RESULTAT : ' + pass + ' passed, ' + fails.length + ' failed');
  if (fails.length) {
    for (const f of fails) console.log('  FAIL ' + f);
    process.exit(1);
  }
})().catch((e) => {
  console.log('ERREUR FATALE : ' + (e && e.stack ? e.stack : e));
  process.exit(1);
});
