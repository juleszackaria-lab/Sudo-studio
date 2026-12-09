/**
 * SUDO STUDIO - D1 : DOCKER LOCAL REEL.
 *
 * Ce module CONSTRUIT les commandes et les VALIDE. Il n'execute rien
 * directement : le routeur demande un plan (plans.js), affiche la commande
 * exacte, puis execute apres approbation via runner.js.
 *
 * Ce qui est refuse ici, avant tout lancement (regle 9 du prompt D1) :
 *   --privileged, --net=host, --pid=host, --ipc=host, --cap-add, --device,
 *   --security-opt, montage d'un chemin hors du projet (sauf confirmation
 *   explicite, qui reste visible dans le plan), nom d'image ou de conteneur
 *   invalide, secret en argument (-e TOKEN=...).
 *
 * ASCII only.
 */
'use strict';

const fs = require('fs');
const path = require('path');
const axios = require('axios');
const pcTools = require('../utils/pcTools');
const runner = require('./runner');

const IMAGE_RE = /^[a-z0-9]([a-z0-9._\/-]*)(:[a-zA-Z0-9._-]{1,128})?$/;
const NAME_RE = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,62}$/;
const FORBIDDEN_FLAGS = ['--privileged', '--net=host', '--network=host', '--pid=host', '--ipc=host',
  '--cap-add', '--device', '--security-opt', '--userns=host'];
const SECRET_KEY_RE = /(TOKEN|SECRET|PASSWORD|PASSWD|APIKEY|API_KEY|PRIVATE_KEY|CREDENTIAL)/i;

function fail(error, code) {
  return { ok: false, error, code: code || 'refused' };
}

function validImage(image) {
  const s = String(image || '');
  if (!s || s.length > 200) return false;
  if (s.includes('..') || /\s/.test(s)) return false;
  return IMAGE_RE.test(s);
}

function validName(name) {
  return NAME_RE.test(String(name || ''));
}

/** Vrai si `p` est dans `root` (ou egal). */
function inside(root, p) {
  const rel = path.relative(path.resolve(root), path.resolve(p));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function checkVolumes(volumes, cwd, confirmOutside) {
  const out = [];
  for (const v of (volumes || [])) {
    const s = String(v);
    const parts = s.split(':');
    if (parts.length < 2) return fail('volume invalide (hote:conteneur attendu) : ' + s);
    const host = parts[0];
    const cont = parts[1];
    if (!path.isAbsolute(host)) return fail('volume : chemin hote absolu attendu : ' + host);
    if (!/^\/[A-Za-z0-9._\/-]*$/.test(cont)) return fail('volume : chemin conteneur invalide : ' + cont);
    if (!inside(cwd, host)) {
      if (!confirmOutside) {
        return fail('montage hors du projet refuse : ' + host +
          ' (confirmer explicitement mount_outside=true, la confirmation apparait dans le plan)', 'outside_project');
      }
    }
    out.push(s);
  }
  return { ok: true, volumes: out };
}

function checkEnv(env) {
  const pairs = [];
  for (const [k, v] of Object.entries(env || {})) {
    if (!/^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(k)) return fail('variable d environnement invalide : ' + k);
    if (SECRET_KEY_RE.test(k)) {
      return fail('secret refuse en argument (-e ' + k + '=...) : utiliser --env-file, jamais la ligne de commande', 'secret_in_args');
    }
    const val = String(v);
    if (val.length > 512 || /\n/.test(val)) return fail('valeur d environnement invalide pour ' + k);
    pairs.push(k + '=' + val);
  }
  return { ok: true, env: pairs };
}

function checkPorts(ports) {
  const out = [];
  for (const p of (ports || [])) {
    const s = String(p);
    const m = /^(\d{1,5}):(\d{1,5})$/.exec(s);
    if (!m) return fail('port invalide (hote:conteneur attendu) : ' + s);
    const a = Number(m[1]); const b = Number(m[2]);
    if (a < 1 || a > 65535 || b < 1 || b > 65535) return fail('port hors plage : ' + s);
    out.push(s);
  }
  return { ok: true, ports: out };
}

function refuseFlags(args) {
  for (const a of args) {
    const s = String(a);
    for (const f of FORBIDDEN_FLAGS) {
      if (s === f || s.startsWith(f + '=') || s.startsWith(f + ' ')) {
        return fail('option interdite en Sudo Studio : ' + f, 'forbidden_flag');
      }
    }
  }
  return { ok: true };
}

// ------------------------------------------------------------------ lecture
async function images(cwd) {
  return runner.run({ tool: 'docker', args: ['images', '--format', '{{.Repository}}\t{{.Tag}}\t{{.ID}}\t{{.Size}}'],
    cwd: cwd || runner.dataDir(), action: 'docker.images', timeoutMs: 30000 });
}

async function ps(cwd) {
  return runner.run({ tool: 'docker',
    args: ['ps', '-a', '--format', '{{.Names}}\t{{.Image}}\t{{.Status}}\t{{.Ports}}'],
    cwd: cwd || runner.dataDir(), action: 'docker.ps', timeoutMs: 30000 });
}

async function logs(cwd, name, tail) {
  const v = validName(name);
  if (!v) return fail('nom de conteneur invalide : ' + name);
  const n = Math.max(1, Math.min(5000, Number(tail) || 200));
  return runner.run({ tool: 'docker', args: ['logs', '--tail', String(n), String(name)],
    cwd: cwd || runner.dataDir(), action: 'docker.logs', timeoutMs: 30000 });
}

async function stats(cwd) {
  return runner.run({ tool: 'docker',
    args: ['stats', '--no-stream', '--format', '{{.Name}}\t{{.CPUPerc}}\t{{.MemUsage}}'],
    cwd: cwd || runner.dataDir(), action: 'docker.stats', timeoutMs: 30000 });
}

async function inspectSize(cwd, image) {
  if (!validImage(image)) return fail('image invalide : ' + image);
  return runner.run({ tool: 'docker', args: ['image', 'inspect', String(image), '--format', '{{.Size}}'],
    cwd: cwd || runner.dataDir(), action: 'docker.inspect', timeoutMs: 30000 });
}

// ------------------------------------------------------------------ plans
function planBuild(o) {
  const opts = o || {};
  const cwd = opts.cwd;
  const tag = String(opts.tag || '');
  if (!validImage(tag)) return fail('tag d image invalide : ' + tag + ' (ex. mon-app:1.0)');
  const dockerfile = opts.dockerfile ? path.resolve(cwd, String(opts.dockerfile)) : path.resolve(cwd, 'Dockerfile');
  if (!fs.existsSync(dockerfile)) return fail('Dockerfile introuvable : ' + dockerfile);
  if (!inside(cwd, dockerfile)) return fail('Dockerfile hors du projet refuse : ' + dockerfile);
  const args = ['build', '-t', tag];
  if (opts.dockerfile) args.push('-f', dockerfile);
  if (opts.noCache) args.push('--no-cache');
  args.push('.');
  const r = refuseFlags(args);
  if (!r.ok) return r;
  return {
    ok: true,
    plan: {
      action: 'docker.build', tool: 'docker', args, cwd,
      summary: 'Construire l image ' + tag + ' depuis ' + path.basename(dockerfile),
      files: [dockerfile, path.join(cwd, '.dockerignore')].filter((f) => fs.existsSync(f)),
      dry_run_available: false,
      dry_run_hint: 'La construction est locale ; le controle statique se fait avec "analyser le Dockerfile".',
      extra: { tag, image_after: tag },
    },
  };
}

function planRun(o) {
  const opts = o || {};
  const cwd = opts.cwd;
  if (!validImage(opts.image)) return fail('image invalide : ' + opts.image);
  const name = opts.name ? String(opts.name) : '';
  if (name && !validName(name)) return fail('nom de conteneur invalide : ' + name + ' (lettres, chiffres, . _ -, 63 max)');
  const envCheck = checkEnv(opts.env);
  if (!envCheck.ok) return envCheck;
  const portCheck = checkPorts(opts.ports);
  if (!portCheck.ok) return portCheck;
  const volCheck = checkVolumes(opts.volumes, cwd, opts.confirmOutside === true);
  if (!volCheck.ok) return volCheck;

  const args = ['run'];
  if (opts.detach !== false) args.push('-d');
  if (name) args.push('--name', name);
  for (const p of portCheck.ports) args.push('-p', p);
  for (const v of volCheck.volumes) args.push('-v', v);
  for (const e of envCheck.env) args.push('-e', e);
  args.push(String(opts.image));
  if (Array.isArray(opts.command) && opts.command.length) {
    for (const c of opts.command) {
      if (typeof c !== 'string' || c.length > 512) return fail('commande de conteneur invalide');
      args.push(c);
    }
  }
  const r = refuseFlags(args);
  if (!r.ok) return r;
  return {
    ok: true,
    plan: {
      action: 'docker.run', tool: 'docker', args, cwd,
      summary: 'Demarrer le conteneur ' + (name || '(nom automatique)') + ' depuis ' + opts.image,
      ports: portCheck.ports,
      volumes: volCheck.volumes,
      env_keys: Object.keys(opts.env || {}),
      removes: [],
      extra: { container: name || null, image: String(opts.image),
        outside_mount: volCheck.volumes.some((v) => !inside(cwd, v.split(':')[0])) },
    },
  };
}

function planStop(o) {
  const opts = o || {};
  if (!validName(opts.name)) return fail('nom de conteneur invalide : ' + opts.name);
  return {
    ok: true,
    plan: { action: 'docker.stop', tool: 'docker', args: ['stop', String(opts.name)], cwd: opts.cwd,
      summary: 'Arreter le conteneur ' + opts.name, removes: [], extra: { container: String(opts.name) } },
  };
}

function planRm(o) {
  const opts = o || {};
  if (!validName(opts.name)) return fail('nom de conteneur invalide : ' + opts.name);
  const args = ['rm'];
  if (opts.force) args.push('-f');
  args.push(String(opts.name));
  return {
    ok: true,
    plan: { action: 'docker.rm', tool: 'docker', args, cwd: opts.cwd,
      summary: 'Supprimer le conteneur ' + opts.name + (opts.force ? ' (force)' : '') +
        ' - le conteneur et ses couches anonymes sont perdus',
      removes: ['conteneur ' + opts.name], extra: { container: String(opts.name) } },
  };
}

const COMPOSE_ACTIONS = new Set(['up', 'down', 'ps', 'logs', 'config', 'build']);

function planCompose(o) {
  const opts = o || {};
  const cwd = opts.cwd;
  const file = path.resolve(cwd || '.', String(opts.file || 'docker-compose.yml'));
  if (!fs.existsSync(file)) return fail('fichier compose introuvable : ' + file);
  if (!inside(cwd, file)) return fail('fichier compose hors du projet refuse');
  const action = String(opts.action || '');
  if (!COMPOSE_ACTIONS.has(action)) return fail('action compose inconnue : ' + action +
    ' (up, down, ps, logs, config, build)');
  const args = ['compose', '-f', file];
  if (action === 'up') { args.push('up', '-d'); if (opts.build) args.push('--build'); }
  else if (action === 'down') args.push('down');
  else if (action === 'logs') args.push('logs', '--tail', String(Math.max(1, Math.min(5000, Number(opts.tail) || 200))));
  else args.push(action);
  const r = refuseFlags(args);
  if (!r.ok) return r;
  return {
    ok: true,
    plan: {
      action: 'docker.compose.' + action, tool: 'docker', args, cwd,
      summary: 'docker compose ' + action + ' (' + path.basename(file) + ')',
      files: [file],
      dry_run_available: action === 'up' || action === 'down' || action === 'build',
      dry_run_hint: action === 'up' || action === 'down' || action === 'build'
        ? 'Verifier la configuration sans rien lancer : action "config".' : null,
      extra: { compose_file: file, compose_action: action },
    },
  };
}

// ------------------------------------------------------------------ sante
/**
 * Controle de sante HTTP. Boucle locale par defaut ; une URL distante n'est
 * acceptee que si l'appelant l'a explicitement autorisee (cible de
 * deploiement) - sinon on refuse plutot que de "tester" une machine inconnue.
 */
async function healthCheck(o) {
  const opts = o || {};
  const url = String(opts.url || '');
  let u;
  try { u = new URL(url); } catch (_) { return fail('URL de sante invalide : ' + url); }
  if (!/^https?:$/.test(u.protocol)) return fail('URL de sante : http(s) attendu');
  const host = u.hostname;
  const loopback = host === 'localhost' || host === '::1' || /^127\./.test(host);
  if (!loopback && !opts.allowRemote) return fail('controle de sante refuse hors boucle locale sans autorisation explicite', 'remote_refused');
  const retries = Math.max(0, Math.min(20, Number(opts.retries) || 0));
  const delayMs = Math.max(100, Math.min(10000, Number(opts.delayMs) || 1000));
  const expect = Number(opts.expectStatus) || 200;
  const timeout = Math.max(500, Math.min(30000, Number(opts.timeoutMs) || 4000));
  const attempts = [];
  for (let i = 0; i <= retries; i += 1) {
    const started = Date.now();
    try {
      const r = await axios.get(url, { timeout, validateStatus: () => true });
      attempts.push({ attempt: i + 1, status: r.status, ms: Date.now() - started });
      if (r.status === expect) return { ok: true, url, attempts, healthy: true };
    } catch (e) {
      attempts.push({ attempt: i + 1, error: runner.masquer(e.message), ms: Date.now() - started });
    }
    if (i < retries) await new Promise((r) => setTimeout(r, delayMs));
  }
  return { ok: false, url, attempts, healthy: false, error: 'controle de sante en echec apres ' + (retries + 1) + ' essai(s)' };
}

/** Outils Docker disponibles (pastilles du panneau). */
async function tools() {
  const d = await pcTools.detect('docker');
  const c = await pcTools.detect('dockerCompose');
  return { docker: d, compose: c };
}

module.exports = {
  images, ps, logs, stats, inspectSize, healthCheck, tools,
  planBuild, planRun, planStop, planRm, planCompose,
  validImage, validName, inside, checkEnv, checkPorts, checkVolumes, refuseFlags,
  COMPOSE_ACTIONS,
};
