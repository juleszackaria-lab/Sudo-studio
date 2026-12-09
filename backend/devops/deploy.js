/**
 * SUDO STUDIO - D1 : DEPLOIEMENT GENERIQUE, OPT-IN.
 *
 * Par defaut ce module REFUSE tout. Un deploiement n'est possible que si les
 * quatre conditions sont reunies :
 *   1. une cible declaree dans <data>/devops/targets.json (ou SUDO_DEVOPS_TARGETS) ;
 *   2. net_policy.json { "deployAllowed": true }  (politique administrateur) ;
 *   3. une approbation FRAICHE, a usage unique (plans.js, 180 s) ;
 *   4. en mode etanche : uniquement une cible locale (127.0.0.1) ou un hote de
 *      la liste interne autorisee.
 *
 * Apres l'execution : controle de sante HTTP ; en cas d'echec, retour arriere
 * automatique SI la cible en definit un, sinon message clair (jamais de
 * "deploye" sans preuve).
 *
 * Une cible (aucun shell : uniquement des tableaux d'arguments) :
 * {
 *   "id": "local", "label": "...", "kind": "docker" | "compose-ssh" | "kubectl" | "script",
 *   "health": "http://127.0.0.1:8099/health",
 *   "deploy":   { "tool": "docker", "args": ["compose", "-f", "docker-compose.yml", "up", "-d"] },
 *   "rollback": { "tool": "docker", "args": ["compose", "-f", "docker-compose.yml", "down"] },
 *   "host": "10.0.0.5"            (obligatoire pour kind=compose-ssh)
 * }
 *
 * ASCII only.
 */
'use strict';

const fs = require('fs');
const path = require('path');
const runner = require('./runner');
const docker = require('./docker');
const pcTools = require('../utils/pcTools');
const netGuard = require('../utils/netGuard');

function targetsFile() {
  if (process.env.SUDO_DEVOPS_TARGETS) return String(process.env.SUDO_DEVOPS_TARGETS);
  return path.join(runner.devopsDir(), 'targets.json');
}

function netPolicyFile() {
  if (process.env.SUDO_DEVOPS_NET_POLICY) return String(process.env.SUDO_DEVOPS_NET_POLICY);
  const a = path.join(runner.dataDir(), 'net_policy.json');
  if (fs.existsSync(a)) return a;
  return path.join(runner.dataDir(), 'agent', 'net_policy.json');
}

function netPolicy() {
  const r = pcTools.readJsonFile(netPolicyFile());
  return {
    ok: r.ok,
    file: r.file,
    deployAllowed: !!(r.ok && r.value && r.value.deployAllowed === true),
    allowedHosts: (r.ok && r.value && Array.isArray(r.value.allowedHosts)) ? r.value.allowedHosts.map(String) : [],
    error: r.ok ? null : r.error,
  };
}

function targets() {
  const r = pcTools.readJsonFile(targetsFile());
  if (!r.ok) {
    return { ok: false, targets: [], file: r.file, error: r.error === 'absent'
      ? 'aucune cible declaree (' + r.file + ')' : r.error };
  }
  const list = Array.isArray(r.value && r.value.targets) ? r.value.targets : [];
  return { ok: true, targets: list, file: r.file };
}

function findTarget(id) {
  const t = targets();
  if (!t.ok) return { ok: false, error: t.error };
  const target = t.targets.find((x) => x && String(x.id) === String(id));
  if (!target) {
    return { ok: false, error: 'cible inconnue : ' + id +
      ' (declarees : ' + (t.targets.map((x) => x.id).join(', ') || 'aucune') + ')' };
  }
  return { ok: true, target, file: t.file };
}

function isLocalHost(host) {
  const h = String(host || '');
  return !h || h === 'localhost' || h === '::1' || /^127\./.test(h);
}

function urlHost(u) {
  try { return new URL(String(u)).hostname; } catch (_) { return null; }
}

/**
 * Construit le plan de deploiement. Ne deploie rien.
 */
function plan(o) {
  const opts = o || {};
  // La politique administrateur est verifiee EN PREMIER : c'est la reponse la
  // plus utile ("le deploiement est interdit sur ce poste"), meme si aucune
  // cible n'est declaree.
  const policy = netPolicy();
  if (!policy.deployAllowed) {
    return { ok: false, code: 'net_policy_refused',
      error: 'deploiement refuse : ' + policy.file + ' doit contenir {"deployAllowed": true} ' +
        '(politique administrateur). Actuel : ' + (policy.ok ? 'deployAllowed=false' : 'fichier ' + policy.error) };
  }

  const t = findTarget(opts.targetId);
  if (!t.ok) return t;
  const target = t.target;

  const healthHost = urlHost(target.health);
  const sealed = (function () { try { return netGuard.isSealed(); } catch (_) { return false; } })();
  if (sealed) {
    // Local = rien ne sort de la machine : l'hote de la cible ET l'URL de
    // sante sont en boucle locale (ou absents). Un "kind: docker" qui pointe
    // vers 10.x n'est PAS local.
    const localTarget = isLocalHost(target.host) && (!healthHost || isLocalHost(healthHost));
    const hostAllowed = (target.host && policy.allowedHosts.includes(String(target.host)))
      || (healthHost && policy.allowedHosts.includes(String(healthHost)));
    if (!localTarget && !hostAllowed) {
      return { ok: false, code: 'sealed_refused',
        error: 'mode etanche actif : cible distante refusee (hote ' + (target.host || healthHost) +
          '). Autorises : cible locale ou hote de net_policy.allowedHosts.' };
    }
  }

  const cmd = target.deploy;
  if (!cmd || typeof cmd !== 'object' || !Array.isArray(cmd.args)) {
    return { ok: false, error: 'cible ' + target.id + ' : "deploy" doit contenir {tool, args[]}' };
  }
  const b = runner.validateBinary(cmd.tool);
  if (!b.ok) return b;
  const a = runner.validateArgs(cmd.args);
  if (!a.ok) return a;

  const cwdRes = runner.resolveCwd(opts.cwd || process.cwd());
  if (!cwdRes.ok) return cwdRes;

  return {
    ok: true,
    plan: {
      action: 'deploy', tool: cmd.tool, args: cmd.args, cwd: cwdRes.cwd,
      summary: 'Deployer sur la cible "' + (target.label || target.id) + '" (' + target.kind + ')' +
        (target.host ? ' vers ' + target.host : '') +
        ' puis controle de sante ' + (target.health || '(aucun)'),
      files: [],
      ports: target.ports || [],
      extra: {
        target_id: target.id, kind: target.kind, host: target.host || null,
        health: target.health || null,
        has_rollback: !!(target.rollback && Array.isArray(target.rollback.args)),
        sealed,
        net_policy: policy.file,
      },
      target: target.id,
    },
  };
}

/**
 * Execute un deploiement DEJA approuve (le routeur verifie le jeton avant).
 * @returns {Promise<object>} resultat honnete : deploye + sante, ou echec + retour arriere.
 */
async function execute(planObj, opts) {
  const o = opts || {};
  const targetId = (planObj && planObj.extra && planObj.extra.target_id) || o.targetId;
  const t = findTarget(targetId);
  if (!t.ok) return t;
  const target = t.target;

  const deployRun = await runner.run({
    tool: planObj.tool, args: planObj.args, cwd: planObj.cwd || o.cwd,
    timeoutMs: o.timeoutMs || 15 * 60 * 1000, user: o.user,
    action: 'deploy:' + target.id, planId: planObj.plan_id, edition: o.edition,
  });
  const base = {
    ok: deployRun.ok,
    deployed: deployRun.ok,
    target: target.id,
    run_id: deployRun.runId,
    exit_code: deployRun.exitCode,
    duration_ms: deployRun.durationMs,
    stdout: deployRun.stdout,
    stderr: deployRun.stderr,
    health: null,
    rollback: null,
  };
  if (!deployRun.ok) {
    base.error = 'deploiement en echec : ' + (deployRun.stderr || deployRun.error || 'code ' + deployRun.exitCode);
    return base;
  }

  if (target.health) {
    const h = await docker.healthCheck({ url: target.health, retries: Number(target.health_retries) || 5,
      delayMs: 2000, allowRemote: true });
    base.health = h;
    if (!h.ok) {
      base.ok = false;
      base.error = 'deploye mais le controle de sante a echoue (' + target.health + ')';
      base.deployed = true;
      base.health_failed = true;
      if (target.rollback && Array.isArray(target.rollback.args)) {
        const rb = await runner.run({
          tool: target.rollback.tool, args: target.rollback.args, cwd: planObj.cwd || o.cwd,
          timeoutMs: 10 * 60 * 1000, user: o.user, action: 'deploy.rollback:' + target.id,
        });
        base.rollback = { executed: true, ok: rb.ok, exit_code: rb.exitCode, run_id: rb.runId,
          error: rb.ok ? null : (rb.stderr || rb.error) };
        base.error += rb.ok ? ' ; retour arriere execute' : ' ; retour arriere en echec';
      } else {
        base.rollback = { executed: false, reason: 'cette cible ne definit pas de retour arriere' };
      }
    }
  } else {
    base.health = { ok: null, reason: 'cette cible ne definit pas de controle de sante : etat non verifie' };
  }
  return base;
}

/** Retour arriere manuel (plan separe, approbation separee). */
function planRollback(o) {
  const opts = o || {};
  const t = findTarget(opts.targetId);
  if (!t.ok) return t;
  const target = t.target;
  if (!target.rollback || !Array.isArray(target.rollback.args)) {
    return { ok: false, error: 'la cible ' + target.id + ' ne definit pas de retour arriere' };
  }
  const b = runner.validateBinary(target.rollback.tool);
  if (!b.ok) return b;
  const a = runner.validateArgs(target.rollback.args);
  if (!a.ok) return a;
  const cwdRes = runner.resolveCwd(opts.cwd || process.cwd());
  if (!cwdRes.ok) return cwdRes;
  return {
    ok: true,
    plan: { action: 'deploy.rollback', tool: target.rollback.tool, args: target.rollback.args,
      cwd: cwdRes.cwd, summary: 'Retour arriere de la cible "' + (target.label || target.id) + '"',
      extra: { target_id: target.id, kind: 'rollback', has_rollback: true } },
  };
}

module.exports = { targetsFile, netPolicyFile, netPolicy, targets, findTarget, plan, execute, planRollback, isLocalHost };
