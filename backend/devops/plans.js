/**
 * SUDO STUDIO - D1 : PLANS ET APPROBATIONS.
 *
 * Toute action qui MODIFIE l'etat (build, run, stop, rm, compose up/down,
 * kubectl apply, deploiement) suit le meme chemin :
 *
 *   1. l'utilisateur demande le PLAN        -> POST /api/devops/plan
 *      reponse : commande exacte, fichiers lus/ecrits, ports, volumes,
 *      duree max, et un jeton d'approbation a usage UNIQUE valable 180 s ;
 *   2. le produit affiche ce plan (panneau ou boite de dialogue) ;
 *   3. l'utilisateur approuve                -> POST /api/devops/execute
 *      { plan_id, approval_token } ;
 *   4. le jeton est consomme : il ne peut pas resservir (rejeu refuse).
 *
 * Un jeton est lie a l'empreinte du plan (action + outil + arguments +
 * dossier). Si un seul octet change, l'approbation ne vaut plus.
 *
 * ASCII only. Aucun secret dans un plan (les arguments sont masques).
 */
'use strict';

const crypto = require('crypto');

const TTL_MS = 180000;
const plans = new Map();          // planId -> plan
const MAX_PLANS = 200;

function sha256(s) {
  return crypto.createHash('sha256').update(String(s)).digest('hex');
}

function prune() {
  const now = Date.now();
  for (const [id, p] of plans) {
    if (p.expires_at_ms < now || p.used) plans.delete(id);
  }
  if (plans.size > MAX_PLANS) {
    const tri = Array.from(plans.values()).sort((a, b) => a.created_at_ms - b.created_at_ms);
    for (const p of tri.slice(0, plans.size - MAX_PLANS)) plans.delete(p.plan_id);
  }
}

/**
 * Cree un plan + son jeton.
 * @param {object} o {action, tool, args, cwd, summary, files, ports, volumes, removes, user, edition, ttlMs, extra}
 */
function create(o) {
  prune();
  const opts = o || {};
  const planId = 'plan-' + crypto.randomBytes(6).toString('hex');
  const token = crypto.randomBytes(24).toString('hex');
  const fingerprint = sha256(JSON.stringify({
    action: opts.action || null,
    tool: opts.tool || null,
    args: opts.args || [],
    cwd: opts.cwd || null,
  }));
  const ttl = Math.max(10000, Math.min(Number(opts.ttlMs) || TTL_MS, 900000));
  const plan = {
    plan_id: planId,
    approval_token: token,
    fingerprint,
    action: opts.action || null,
    tool: opts.tool || null,
    args: opts.args || [],
    cwd: opts.cwd || null,
    summary: opts.summary || '',
    files: opts.files || [],
    ports: opts.ports || [],
    volumes: opts.volumes || [],
    removes: opts.removes || [],
    env_keys: opts.envKeys || [],
    timeout_ms: opts.timeoutMs || null,
    user: opts.user || 'inconnu',
    edition: opts.edition || null,
    dry_run_available: !!opts.dryRunAvailable,
    dry_run_hint: opts.dryRunHint || null,
    extra: opts.extra || null,
    created_at: new Date().toISOString(),
    created_at_ms: Date.now(),
    expires_at: new Date(Date.now() + ttl).toISOString(),
    expires_at_ms: Date.now() + ttl,
    used: false,
  };
  plans.set(planId, plan);
  return publicView(plan);
}

function publicView(p) {
  return {
    plan_id: p.plan_id,
    approval_token: p.approval_token,
    action: p.action,
    command: { tool: p.tool, args: p.args, cwd: p.cwd },
    summary: p.summary,
    files: p.files,
    ports: p.ports,
    volumes: p.volumes,
    removes: p.removes,
    env_keys: p.env_keys,
    timeout_ms: p.timeout_ms,
    edition: p.edition,
    dry_run_available: p.dry_run_available,
    dry_run_hint: p.dry_run_hint,
    extra: p.extra,
    expires_at: p.expires_at,
    single_use: true,
  };
}

/**
 * Consomme un jeton : usage unique, lie a l'empreinte, expire.
 * @returns {{ok:boolean, plan?:object, error?:string, code?:string}}
 */
function consume(planId, token, fingerprint) {
  // Pas de prune() ici : il effacerait un plan expire AVANT qu on puisse
  // repondre "expire" au lieu de "inconnu" (message utile pour l'utilisateur).
  const p = plans.get(String(planId || ''));
  if (!p) return { ok: false, code: 'unknown_plan', error: 'plan inconnu ou expire (redemander le plan)' };
  if (p.used) return { ok: false, code: 'already_used', error: 'approbation deja utilisee (usage unique)' };
  if (Date.now() > p.expires_at_ms) {
    plans.delete(p.plan_id);
    return { ok: false, code: 'expired', error: 'approbation expiree (180 s) : redemander le plan' };
  }
  if (!token || String(token) !== p.approval_token) {
    return { ok: false, code: 'bad_token', error: 'jeton d approbation invalide' };
  }
  if (fingerprint && String(fingerprint) !== p.fingerprint) {
    return { ok: false, code: 'changed', error: 'le plan a change depuis l approbation : redemander le plan' };
  }
  p.used = true;                     // consomme AVANT l execution : pas de rejeu concurrent
  plans.delete(p.plan_id);
  return { ok: true, plan: p };
}

function get(planId) {
  const p = plans.get(String(planId || ''));
  if (!p || Date.now() > p.expires_at_ms) return null;
  return publicView(p);
}

function clear() { plans.clear(); }

module.exports = { create, consume, get, clear, publicView, TTL_MS, _plans: plans };
