const express = require('express');
const router = express.Router();
const path = require('path');
const logger = require('../utils/logger');
const { verifyToken, requireAdmin } = require('../middleware/auth.middleware');
const { requireFeature } = require('../middleware/license.middleware'); // P16: edition gates
const licCore = require('../src/license/license'); // P16: per-type cicd check

const runner = require('../devops/runner');
const plans = require('../devops/plans');
const docker = require('../devops/docker');
const dockerfile = require('../devops/dockerfile');
const k8s = require('../devops/k8s');
const deploy = require('../devops/deploy');
const pipeline = require('../devops/pipeline');
const pcTools = require('../utils/pcTools');

/**
 * P28: this module used to also serve /simulate, /metrics, /deploy,
 * /deployments and /rollback, which returned canned/random data
 * (Math.random metrics, hardcoded deployments). Those fake endpoints
 * were DELETED. Only real code lives here.
 *
 * D1 (DevOps reel) : les routes d'EXECUTION ajoutees ici lancent de vraies
 * commandes (docker, kubectl, helm, ssh) avec un tableau d'arguments, jamais
 * une chaine de shell. Toute action qui modifie l'etat passe par un PLAN
 * affiche puis une approbation a usage unique (/api/devops/plan puis
 * /api/devops/execute). Chaque execution est journalisee (runs/ + audit.jsonl).
 *
 * POST /api/devops/generate { type, stack?, options? }
 * Renders Dockerfile / docker-compose / github-actions / gitlab-ci /
 * kubernetes / nginx / .env.example templates (team edition; CI/CD
 * pipeline files require enterprise 'cicd').
 */

// D1 : un seul point de passage pour l'edition (Team = devops, CI/CD =
// entreprise, verifie dans les routes concernees).
router.use('/api/devops', verifyToken, requireFeature('devops'));

function user(req) { return (req.user && req.user.username) || 'inconnu'; }
function edition() {
  try { const s = licCore.getStatus(); return s && s.edition ? s.edition : 'community'; } catch (_) { return 'community'; }
}
function refuse(res, r, status) {
  return res.status(status || 400).json({ success: false, error: r.error, code: r.code || null });
}
function internal(res, e, what) {
  logger.error('DevOps ' + what + ' failed', { error: e.message });
  return res.status(500).json({ success: false, error: e.message });
}

// ---------------------------------------------------------------------------
// Generation de fichiers (existant, inchange)
// ---------------------------------------------------------------------------
router.post('/api/devops/generate', async (req, res) => {
  try {
    const { type, stack = 'node', options = {} } = req.body;

    if (!type) {
      return res.status(400).json({
        error: 'type is required',
        allowed_types: ['dockerfile', 'docker-compose', 'github-actions', 'gitlab-ci', 'kubernetes', 'nginx', 'env']
      });
    }

    // P16: CI/CD pipeline files are an Enterprise feature ('cicd'); the rest is Team ('devops').
    if (type === 'github-actions' || type === 'gitlab-ci') {
      const g = licCore.guardFeature('cicd');
      if (!g.allowed) {
        return res.status(403).json({ error: g.message, feature: 'cicd', edition: g.edition, need: g.need });
      }
    }

    logger.info('DevOps file generation started', {
      user: req.user.username,
      type, stack, options
    });

    let content = '';
    let filename = '';

    switch (type) {
      case 'dockerfile':
        filename = 'Dockerfile';
        if (stack === 'python') {
          content = `FROM python:3.11-slim\nWORKDIR /app\nCOPY requirements.txt .\nRUN pip install -r requirements.txt\nCOPY . .\nEXPOSE 6000\nCMD ["python", "server.enterprise.py"]`;
        } else {
          content = `FROM node:18-alpine\nWORKDIR /app\nCOPY package*.json ./\nRUN npm ci --only=production\nCOPY . .\nEXPOSE 5000\nCMD ["node", "server.js"]`;
        }
        break;
      case 'docker-compose':
        filename = 'docker-compose.yml';
        content = `version: '3.8'\nservices:\n  backend:\n    build: .\n    ports:\n      - "5000:5000"\n    environment:\n      - NODE_ENV=production\n  runtime:\n    build:\n      context: ./backend/runtime\n    ports:\n      - "6000:6000"`;
        break;
      case 'github-actions':
        filename = '.github/workflows/ci.yml';
        content = `name: CI\non: [push, pull_request]\njobs:\n  build:\n    runs-on: ubuntu-latest\n    steps:\n      - uses: actions/checkout@v4\n      - uses: actions/setup-node@v4\n        with:\n          node-version: '18'\n      - run: npm ci\n      - run: npm test`;
        break;
      case 'gitlab-ci':
        filename = '.gitlab-ci.yml';
        content = `stages:\n  - build\n  - test\n  - deploy\nbuild:\n  stage: build\n  script:\n    - npm ci\ntest:\n  stage: test\n  script:\n    - npm test`;
        break;
      case 'kubernetes':
        filename = 'k8s-deployment.yml';
        content = `apiVersion: apps/v1\nkind: Deployment\nmetadata:\n  name: sudo-studio\nspec:\n  replicas: 1\n  selector:\n    matchLabels:\n      app: sudo-studio\n  template:\n    metadata:\n      labels:\n        app: sudo-studio\n    spec:\n      containers:\n      - name: backend\n        image: sudo-studio:latest\n        ports:\n        - containerPort: 5000`;
        break;
      case 'nginx':
        filename = 'nginx.conf';
        content = `server {\n    listen 80;\n    location / {\n        proxy_pass http://localhost:5000;\n        proxy_http_version 1.1;\n        proxy_set_header Upgrade $http_upgrade;\n        proxy_set_header Connection 'upgrade';\n        proxy_set_header Host $host;\n    }\n}`;
        break;
      case 'env':
        filename = '.env.example';
        content = `# Sudo Studio Environment Variables\nNODE_ENV=development\nPORT=5000\nJWT_SECRET=your-secret-key-change-in-production\nPYTHON_RUNTIME_URL=http://127.0.0.1:6000`;
        break;
      default:
        return res.status(400).json({ error: `Unknown type: ${type}` });
    }

    res.json({
      success: true,
      status: 'generated',
      type,
      stack,
      filename,
      content,
      size_bytes: content.length,
      timestamp: new Date().toISOString()
    });

  } catch (error) {
    logger.error('DevOps generation failed', { error: error.message });
    res.status(500).json({ error: error.message });
  }
});

// ---------------------------------------------------------------------------
// D1 : outils du PC (pastilles du panneau)
// ---------------------------------------------------------------------------
router.get('/api/devops/tools', async (req, res) => {
  try {
    const fresh = String(req.query.fresh || '') === '1';
    const out = {};
    for (const name of pcTools.devopsTools()) out[name] = await pcTools.detect(name, { fresh });
    res.json({ success: true, tools: out, platform: process.platform,
      cwd: process.cwd(), journal_dir: runner.runsDir(), audit_file: runner.auditFile() });
  } catch (e) { internal(res, e, 'tools'); }
});

// ---------------------------------------------------------------------------
// D1 : plans et approbations
// ---------------------------------------------------------------------------
const READ_ONLY_OPS = new Set(['docker.images', 'docker.ps', 'docker.logs', 'docker.stats',
  'docker.compose.ps', 'docker.compose.logs', 'docker.compose.config', 'dockerfile.analyze']);

function buildPlan(op, p) {
  const cwd = p.cwd;
  switch (op) {
    case 'docker.build': return docker.planBuild(p);
    case 'docker.run': return docker.planRun(p);
    case 'docker.stop': return docker.planStop(p);
    case 'docker.rm': return docker.planRm(p);
    case 'docker.compose.up': return docker.planCompose(Object.assign({}, p, { action: 'up' }));
    case 'docker.compose.down': return docker.planCompose(Object.assign({}, p, { action: 'down' }));
    case 'docker.compose.build': return docker.planCompose(Object.assign({}, p, { action: 'build' }));
    case 'dockerfile.measure': {
      if (!p.dockerfile && !require('fs').existsSync(path.join(cwd, 'Dockerfile'))) {
        return { ok: false, error: 'Dockerfile introuvable dans ' + cwd };
      }
      const df = p.dockerfile ? path.resolve(cwd, p.dockerfile) : path.resolve(cwd, 'Dockerfile');
      const tag = String(p.tag || ('sudo-devops-measure:' + Date.now()));
      return { ok: true, plan: {
        action: 'dockerfile.measure', tool: 'docker', args: ['build', '-t', tag, '-f', df, '.'],
        cwd, summary: 'Construire l image pour MESURER sa taille (' + tag + ')',
        files: [df], extra: { tag, measured_size: true },
      } };
    }
    case 'k8s.apply': return k8s.planApply(p);
    case 'k8s.undo': return k8s.planUndo(p);
    case 'deploy': {
      const r = deploy.plan(p);
      return r;
    }
    case 'deploy.rollback': return deploy.planRollback(p);
    default:
      return { ok: false, error: 'operation inconnue : ' + op +
        ' (docker.build, docker.run, docker.stop, docker.rm, docker.compose.up|down|build, ' +
        'dockerfile.measure, k8s.apply, k8s.undo, deploy, deploy.rollback)' };
  }
}

router.post('/api/devops/plan', async (req, res) => {
  try {
    const op = String((req.body && req.body.op) || '');
    const p = Object.assign({}, req.body && req.body.params || {});
    if (!p.cwd && req.body && req.body.cwd) p.cwd = req.body.cwd;
    if (!p.cwd) return res.status(400).json({ success: false, error: 'cwd requis (dossier du projet)' });
    const cwdRes = runner.resolveCwd(p.cwd);
    if (!cwdRes.ok) return res.status(400).json({ success: false, error: cwdRes.error });
    p.cwd = cwdRes.cwd;
    p.user = user(req);

    const built = buildPlan(op, p);
    if (!built.ok) return refuse(res, built);

    const plan = plans.create(Object.assign({}, built.plan, {
      user: user(req), edition: edition(),
    }));
    runner.audit({ user: user(req), action: 'devops.plan', tool: plan.command.tool,
      args: plan.command.args, cwd: plan.command.cwd, planId: plan.plan_id, edition: edition(),
      ok: true, detail: plan.action });
    res.json({ success: true, plan });
  } catch (e) { internal(res, e, 'plan'); }
});

router.post('/api/devops/execute', async (req, res) => {
  try {
    const planId = req.body && req.body.plan_id;
    const token = req.body && req.body.approval_token;
    const c = plans.consume(planId, token);
    if (!c.ok) return res.status(409).json({ success: false, error: c.error, code: c.code });
    const plan = c.plan;

    let result;
    if (plan.action === 'dockerfile.measure') {
      const m = await dockerfile.measure({ cwd: plan.cwd, dockerfile: null, tag: (plan.extra || {}).tag,
        user: user(req) });
      result = Object.assign({ runId: m.build_run_id }, m);
    } else if (plan.action === 'deploy' || plan.action === 'deploy.rollback') {
      const d = await deploy.execute(plan, { user: user(req), cwd: plan.cwd, edition: edition() });
      result = d;
    } else {
      result = await runner.run({ tool: plan.tool, args: plan.args, cwd: plan.cwd,
        user: user(req), action: plan.action, planId: plan.plan_id, edition: edition() });
    }

    const ok = result.ok === true;
    runner.audit({ user: user(req), action: 'devops.execute', tool: plan.tool, args: plan.args,
      cwd: plan.cwd, runId: result.runId || null, planId: plan.plan_id, edition: edition(),
      ok, exitCode: result.exitCode, detail: ok ? plan.action : (result.error || '') });
    res.status(ok ? 200 : 500).json(Object.assign({ success: ok, action: plan.action }, result));
  } catch (e) { internal(res, e, 'execute'); }
});

// ---------------------------------------------------------------------------
// D1 : lectures Docker (aucune approbation : rien n'est modifie)
// ---------------------------------------------------------------------------
router.post('/api/devops/docker/images', async (req, res) => {
  try { res.json(Object.assign({ success: true }, await docker.images(req.body && req.body.cwd))); }
  catch (e) { internal(res, e, 'docker.images'); }
});
router.post('/api/devops/docker/ps', async (req, res) => {
  try { res.json(Object.assign({ success: true }, await docker.ps(req.body && req.body.cwd))); }
  catch (e) { internal(res, e, 'docker.ps'); }
});
router.post('/api/devops/docker/logs', async (req, res) => {
  try {
    const r = await docker.logs(req.body && req.body.cwd, req.body && req.body.name, req.body && req.body.tail);
    res.status(r.ok ? 200 : 400).json(Object.assign({ success: r.ok }, r));
  } catch (e) { internal(res, e, 'docker.logs'); }
});
router.post('/api/devops/docker/stats', async (req, res) => {
  try { res.json(Object.assign({ success: true }, await docker.stats(req.body && req.body.cwd))); }
  catch (e) { internal(res, e, 'docker.stats'); }
});
router.post('/api/devops/docker/compose/config', async (req, res) => {
  try {
    const cwd = (req.body && req.body.cwd) || process.cwd();
    const built = docker.planCompose(Object.assign({}, req.body, { cwd, action: 'config' }));
    if (!built.ok) return refuse(res, built);
    // "compose config" ne modifie rien : lecture directe
    const r = await runner.run({ tool: 'docker', args: built.plan.args, cwd, action: 'docker.compose.config',
      user: user(req) });
    res.status(r.ok ? 200 : 400).json(Object.assign({ success: r.ok, validated: r.ok }, r));
  } catch (e) { internal(res, e, 'docker.compose.config'); }
});
router.post('/api/devops/docker/health', async (req, res) => {
  try {
    const r = await docker.healthCheck({ url: req.body && req.body.url,
      retries: req.body && req.body.retries, allowRemote: true });
    res.status(r.ok ? 200 : 400).json(Object.assign({ success: r.ok }, r));
  } catch (e) { internal(res, e, 'docker.health'); }
});

// ---------------------------------------------------------------------------
// D1 : Dockerfile (analyse / optimisation / mesure)
// ---------------------------------------------------------------------------
router.post('/api/devops/dockerfile/analyze', async (req, res) => {
  try {
    const cwd = req.body && req.body.cwd;
    if (!cwd) return res.status(400).json({ success: false, error: 'cwd requis' });
    const a = dockerfile.analyzeProject(cwd, req.body && req.body.file);
    if (!a.ok) return refuse(res, a, 404);
    const prop = dockerfile.propose(cwd, a.content);
    res.json({ success: true, file: a.file, score: a.score, findings: a.findings, stages: a.stages,
      base: a.base, has_dockerignore: a.has_dockerignore,
      proposal: prop.ok ? { diff: prop.diff, stats: prop.stats, candidate: prop.candidate, stack: prop.stack,
        note: prop.note } : { refused: prop.error } });
  } catch (e) { internal(res, e, 'dockerfile.analyze'); }
});

router.post('/api/devops/dockerfile/measure', async (req, res) => {
  try {
    const cwd = req.body && req.body.cwd;
    if (!cwd) return res.status(400).json({ success: false, error: 'cwd requis' });
    const tag = String((req.body && req.body.tag) || ('sudo-devops-measure:' + Date.now()));
    // Mesure = une construction reelle : elle passe par un plan approuve.
    const built = buildPlan('dockerfile.measure', { cwd, tag, dockerfile: req.body && req.body.dockerfile });
    if (!built.ok) return refuse(res, built);
    const plan = plans.create(Object.assign({}, built.plan, { user: user(req), edition: edition() }));
    res.json({ success: true, requires_approval: true, plan,
      note: 'La taille est mesuree par une vraie construction : approuver le plan, puis executer.' });
  } catch (e) { internal(res, e, 'dockerfile.measure'); }
});

// ---------------------------------------------------------------------------
// D1 : Kubernetes
// ---------------------------------------------------------------------------
router.post('/api/devops/k8s/contexts', async (req, res) => {
  try { res.json(Object.assign({ success: true }, await k8s.contexts(req.body && req.body.cwd))); }
  catch (e) { internal(res, e, 'k8s.contexts'); }
});
router.post('/api/devops/k8s/diff', async (req, res) => {
  try {
    const r = await k8s.diff(Object.assign({}, req.body, { user: user(req) }));
    res.status(r.ok ? 200 : 400).json(Object.assign({ success: r.ok }, r));
  } catch (e) { internal(res, e, 'k8s.diff'); }
});
router.post('/api/devops/k8s/dryrun', async (req, res) => {
  try {
    const r = await k8s.dryRun(Object.assign({}, req.body, { user: user(req) }));
    res.status(r.ok ? 200 : 400).json(Object.assign({ success: r.ok }, r));
  } catch (e) { internal(res, e, 'k8s.dryrun'); }
});
router.post('/api/devops/k8s/logs', async (req, res) => {
  try {
    const r = await k8s.logs(Object.assign({}, req.body, { user: user(req) }));
    res.status(r.ok ? 200 : 400).json(Object.assign({ success: r.ok }, r));
  } catch (e) { internal(res, e, 'k8s.logs'); }
});
router.post('/api/devops/k8s/rollout', async (req, res) => {
  try {
    const r = await k8s.rolloutStatus(Object.assign({}, req.body, { user: user(req) }));
    res.status(r.ok ? 200 : 400).json(Object.assign({ success: r.ok }, r));
  } catch (e) { internal(res, e, 'k8s.rollout'); }
});

// ---------------------------------------------------------------------------
// D1 : deploiement (opt-in) et cibles
// ---------------------------------------------------------------------------
router.get('/api/devops/targets', async (req, res) => {
  try {
    const t = deploy.targets();
    const policy = deploy.netPolicy();
    res.json({ success: t.ok, targets: t.targets, file: t.file, error: t.error || null,
      net_policy: { file: policy.file, deployAllowed: policy.deployAllowed, allowed_hosts: policy.allowedHosts,
        error: policy.error } });
  } catch (e) { internal(res, e, 'targets'); }
});

// ---------------------------------------------------------------------------
// D1 : pipelines CI/CD (Enterprise) - generation + VALIDATION
// ---------------------------------------------------------------------------
router.post('/api/devops/pipeline/generate', async (req, res) => {
  try {
    const g = licCore.guardFeature('cicd');
    if (!g.allowed) {
      return res.status(403).json({ success: false, error: g.message, feature: 'cicd', edition: g.edition, need: g.need });
    }
    const cwd = (req.body && req.body.cwd) || process.cwd();
    const r = await pipeline.generate(Object.assign({}, req.body, { cwd }));
    res.json(Object.assign({ success: true, remote_executed: false }, r));
  } catch (e) { internal(res, e, 'pipeline.generate'); }
});

router.post('/api/devops/pipeline/validate', async (req, res) => {
  try {
    const content = String((req.body && req.body.content) || '');
    const platform = String((req.body && req.body.platform) || 'github');
    const v = pipeline.validateText(content, platform === 'gitlab' ? 'gitlab' : 'github');
    const lint = platform === 'github' ? await pipeline.actionlint(content) : { ok: null, available: false,
      reason: 'actionlint ne couvre que GitHub Actions' };
    res.json({ success: v.ok, validation: v, linter: lint, remote_executed: false });
  } catch (e) { internal(res, e, 'pipeline.validate'); }
});

// ---------------------------------------------------------------------------
// D1 : historique, journaux, annulation
// ---------------------------------------------------------------------------
router.get('/api/devops/runs', async (req, res) => {
  try {
    res.json({ success: true, runs: runner.listRuns(Number(req.query.limit) || 20),
      journal_dir: runner.runsDir(), audit_file: runner.auditFile() });
  } catch (e) { internal(res, e, 'runs'); }
});

router.get('/api/devops/runs/:id', async (req, res) => {
  try {
    const d = runner.runDetail(req.params.id, Number(req.query.lines) || 200);
    res.status(d.ok ? 200 : 404).json(Object.assign({ success: d.ok }, d));
  } catch (e) { internal(res, e, 'runDetail'); }
});

router.get('/api/devops/audit', async (req, res) => {
  try { res.json({ success: true, events: runner.readAudit(Number(req.query.limit) || 50),
    file: runner.auditFile() }); }
  catch (e) { internal(res, e, 'audit'); }
});

router.post('/api/devops/cancel', async (req, res) => {
  try {
    const r = runner.cancel(req.body && req.body.run_id, user(req));
    res.status(r.ok ? 200 : 404).json(Object.assign({ success: r.ok }, r));
  } catch (e) { internal(res, e, 'cancel'); }
});

module.exports = router;
