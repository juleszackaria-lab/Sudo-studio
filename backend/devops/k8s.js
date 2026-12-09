/**
 * SUDO STUDIO - D1 : KUBERNETES (reel, mais borne).
 *
 * Ce module ne "simule" jamais un cluster. Sans kubectl ou sans contexte, il
 * repond qu'il ne peut pas, avec la procedure. Avec kubectl :
 *   - lecture  : contextes disponibles, contexte courant (aucune approbation) ;
 *   - securise : kubectl diff et kubectl apply --dry-run=server (lecture) ;
 *   - action   : apply (PLAN + approbation), rollout status, logs, undo.
 *
 * Liste blanche de contextes : fichier
 *   <data>/devops/k8s-contexts.json   { "allowed": ["kind-dev","staging"], "production": ["prod-paris"] }
 * ou variable SUDO_K8S_CONTEXTS="kind-dev,staging".
 * Par defaut (aucune liste) : les lectures passent, AUCUN apply n'est permis.
 * Un contexte de production exige de taper son nom (champ confirm).
 *
 * ASCII only.
 */
'use strict';

const fs = require('fs');
const path = require('path');
const runner = require('./runner');
const docker = require('./docker');

function configFile() { return path.join(runner.devopsDir(), 'k8s-contexts.json'); }

function config() {
  const env = String(process.env.SUDO_K8S_CONTEXTS || '').trim();
  if (env) {
    const allowed = env.split(',').map((s) => s.trim()).filter(Boolean);
    return { allowed, production: allowed.filter((c) => /prod/i.test(c)), source: 'env' };
  }
  const r = require('../utils/pcTools').readJsonFile(configFile());
  if (!r.ok || !r.value) return { allowed: [], production: [], source: 'absent' };
  return {
    allowed: Array.isArray(r.value.allowed) ? r.value.allowed.map(String) : [],
    production: Array.isArray(r.value.production) ? r.value.production.map(String) : [],
    source: 'fichier',
  };
}

function isProduction(context, cfg) {
  const c = String(context || '');
  const conf = cfg || config();
  if (conf.production.includes(c)) return true;
  return /(^|[-_])prod(uction)?([-_]|$)/i.test(c);
}

async function contexts(cwd) {
  const k = await docker.tools ? null : null; // pas de dependance circulaire : kubectl via runner
  const r = await runner.run({ tool: 'kubectl', args: ['config', 'get-contexts', '-o', 'name'],
    cwd: cwd || runner.dataDir(), action: 'k8s.contexts', timeoutMs: 20000 });
  if (!r.ok) {
    return { ok: false, error: r.refused ? r.error : 'kubectl indisponible ou sans contexte',
      detail: r.stderr || r.error || '', contexts: [], whitelist: config() };
  }
  const list = String(r.stdout || '').split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  const cfg = config();
  return {
    ok: true,
    contexts: list.map((name) => ({ name, allowed: cfg.allowed.includes(name), production: isProduction(name, cfg) })),
    current: await current(cwd),
    whitelist: cfg,
    note: cfg.allowed.length ? null
      : 'aucune liste blanche configuree : les operations qui modifient le cluster sont refusees ' +
        '(voir ' + configFile() + ')',
  };
}

async function current(cwd) {
  const r = await runner.run({ tool: 'kubectl', args: ['config', 'current-context'],
    cwd: cwd || runner.dataDir(), action: 'k8s.current', timeoutMs: 15000 });
  return r.ok ? String(r.stdout || '').trim() : null;
}

function checkFile(cwd, file) {
  const f = path.resolve(cwd, String(file || ''));
  if (!fs.existsSync(f)) return { ok: false, error: 'manifeste introuvable : ' + f };
  if (!docker.inside(cwd, f)) return { ok: false, error: 'manifeste hors du projet refuse : ' + f };
  return { ok: true, file: f };
}

function checkContext(context, opts) {
  const cfg = config();
  const c = String(context || '');
  if (!c) return { ok: false, error: 'contexte kubectl manquant' };
  if (!cfg.allowed.includes(c)) {
    return { ok: false, code: 'context_not_allowed',
      error: 'contexte non autorise : ' + c + ' (liste blanche : ' +
        (cfg.allowed.length ? cfg.allowed.join(', ') : 'aucune') + ')' };
  }
  if (isProduction(c, cfg)) {
    const confirm = String((opts && opts.confirm) || '');
    if (confirm !== c) {
      return { ok: false, code: 'confirm_required',
        error: 'contexte de PRODUCTION : taper le nom du contexte pour confirmer (recu : "' + confirm + '")' };
    }
  }
  return { ok: true, context: c, production: isProduction(c, cfg) };
}

function baseArgs(args, context, namespace) {
  const out = args.slice();
  if (context) out.push('--context', String(context));
  if (namespace) out.push('-n', String(namespace));
  return out;
}

function validNamespace(ns) {
  return !ns || /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/.test(String(ns));
}

/** kubectl diff : lecture, aucun changement. */
async function diff(o) {
  const opts = o || {};
  const f = checkFile(opts.cwd, opts.file);
  if (!f.ok) return f;
  if (!validNamespace(opts.namespace)) return { ok: false, error: 'namespace invalide' };
  const args = baseArgs(['diff', '-f', f.file], opts.context, opts.namespace);
  const r = await runner.run({ tool: 'kubectl', args, cwd: opts.cwd, action: 'k8s.diff',
    timeoutMs: 120000, user: opts.user });
  // kubectl diff renvoie 1 quand il y a des differences : ce n est pas une erreur.
  const differences = r.exitCode === 1;
  return { ok: r.ok || differences, differences, exit_code: r.exitCode,
    diff: r.stdout, error: r.ok || differences ? null : (r.stderr || r.error), runId: r.runId };
}

/** kubectl apply --dry-run=server : validation, aucun changement applique. */
async function dryRun(o) {
  const opts = o || {};
  const f = checkFile(opts.cwd, opts.file);
  if (!f.ok) return f;
  if (!validNamespace(opts.namespace)) return { ok: false, error: 'namespace invalide' };
  const args = baseArgs(['apply', '--dry-run=server', '-f', f.file], opts.context, opts.namespace);
  const r = await runner.run({ tool: 'kubectl', args, cwd: opts.cwd, action: 'k8s.dryrun',
    timeoutMs: 120000, user: opts.user });
  return { ok: r.ok, dry_run: true, applied: false, stdout: r.stdout, error: r.ok ? null : (r.stderr || r.error),
    runId: r.runId };
}

/** Plan d'apply (rien n'est applique ici). */
function planApply(o) {
  const opts = o || {};
  const f = checkFile(opts.cwd, opts.file);
  if (!f.ok) return f;
  if (!validNamespace(opts.namespace)) return { ok: false, error: 'namespace invalide' };
  const c = checkContext(opts.context, opts);
  if (!c.ok) return c;
  const args = baseArgs(['apply', '-f', f.file], c.context, opts.namespace);
  return {
    ok: true,
    plan: {
      action: 'k8s.apply', tool: 'kubectl', args, cwd: opts.cwd,
      summary: 'Appliquer ' + path.basename(f.file) + ' sur le contexte ' + c.context +
        (opts.namespace ? ' (namespace ' + opts.namespace + ')' : '') +
        (c.production ? ' - PRODUCTION' : ''),
      files: [f.file],
      dry_run_available: true,
      dry_run_hint: 'kubectl diff et apply --dry-run=server sont deja disponibles sans rien modifier.',
      extra: { context: c.context, namespace: opts.namespace || null, production: c.production },
    },
  };
}

async function rolloutStatus(o) {
  const opts = o || {};
  if (!/^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/.test(String(opts.deployment || ''))) {
    return { ok: false, error: 'nom de deployment invalide' };
  }
  if (!validNamespace(opts.namespace)) return { ok: false, error: 'namespace invalide' };
  const args = baseArgs(['rollout', 'status', 'deployment/' + opts.deployment, '--timeout=' + (opts.timeout || '120s')],
    opts.context, opts.namespace);
  const r = await runner.run({ tool: 'kubectl', args, cwd: opts.cwd || runner.dataDir(),
    action: 'k8s.rollout_status', timeoutMs: 180000, user: opts.user });
  return { ok: r.ok, stdout: r.stdout, error: r.ok ? null : (r.stderr || r.error), runId: r.runId };
}

async function logs(o) {
  const opts = o || {};
  if (!/^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/.test(String(opts.deployment || ''))) {
    return { ok: false, error: 'nom de deployment invalide' };
  }
  const tail = Math.max(1, Math.min(5000, Number(opts.tail) || 200));
  const args = baseArgs(['logs', 'deployment/' + opts.deployment, '--tail', String(tail)],
    opts.context, opts.namespace);
  const r = await runner.run({ tool: 'kubectl', args, cwd: opts.cwd || runner.dataDir(),
    action: 'k8s.logs', timeoutMs: 60000, user: opts.user });
  return { ok: r.ok, stdout: r.stdout, error: r.ok ? null : (r.stderr || r.error), runId: r.runId };
}

/** Plan de retour arriere (rollout undo). */
function planUndo(o) {
  const opts = o || {};
  if (!/^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/.test(String(opts.deployment || ''))) {
    return { ok: false, error: 'nom de deployment invalide' };
  }
  if (!validNamespace(opts.namespace)) return { ok: false, error: 'namespace invalide' };
  const c = checkContext(opts.context, opts);
  if (!c.ok) return c;
  const args = baseArgs(['rollout', 'undo', 'deployment/' + opts.deployment], c.context, opts.namespace);
  return {
    ok: true,
    plan: { action: 'k8s.undo', tool: 'kubectl', args, cwd: opts.cwd || runner.dataDir(),
      summary: 'Revenir a la revision precedente de ' + opts.deployment + ' sur ' + c.context,
      extra: { context: c.context, namespace: opts.namespace || null, production: c.production } },
  };
}

module.exports = {
  config, configFile, isProduction, contexts, current, checkContext, checkFile, validNamespace,
  diff, dryRun, planApply, rolloutStatus, logs, planUndo,
};
