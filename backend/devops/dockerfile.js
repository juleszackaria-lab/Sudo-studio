/**
 * SUDO STUDIO - D1 : ANALYSE ET OPTIMISATION DU DOCKERFILE.
 *
 * Analyse DETERMINISTE (aucun modele) : les regles ci-dessous sont du texte,
 * lisible et verifiable. Chaque constat a une gravite et une correction
 * proposee. L'optimisation produit un Dockerfile candidat + un diff ; rien
 * n'est ecrit sans approbation.
 *
 * La taille n'est JAMAIS annoncee : elle est MESUREE par deux constructions
 * reelles (avant / apres) quand Docker est present. Sinon on repond
 * "non mesure" et on dit pourquoi.
 *
 * ASCII only.
 */
'use strict';

const fs = require('fs');
const path = require('path');
const runner = require('./runner');
const pcTools = require('../utils/pcTools');

const DOSSIER_PROPOSE = '.sudo-devops';

// ------------------------------------------------------------------ diff
/** Diff ligne a ligne (LCS) au format unifie simplifie. */
function diffLines(aText, bText) {
  const a = String(aText).split(/\r?\n/);
  const b = String(bText).split(/\r?\n/);
  const n = a.length; const m = b.length;
  const lcs = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i -= 1) {
    for (let j = m - 1; j >= 0; j -= 1) {
      lcs[i][j] = a[i] === b[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
    }
  }
  const out = [];
  let i = 0; let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) { out.push('  ' + a[i]); i += 1; j += 1; }
    else if (lcs[i + 1][j] >= lcs[i][j + 1]) { out.push('- ' + a[i]); i += 1; }
    else { out.push('+ ' + b[j]); j += 1; }
  }
  while (i < n) { out.push('- ' + a[i]); i += 1; }
  while (j < m) { out.push('+ ' + b[j]); j += 1; }
  return out.join('\n');
}

function diffStat(diff) {
  let add = 0; let del = 0;
  for (const l of String(diff).split('\n')) {
    if (l.startsWith('+ ')) add += 1;
    if (l.startsWith('- ')) del += 1;
  }
  return { added: add, removed: del };
}

// ------------------------------------------------------------------ analyse
/**
 * @param {string} content contenu du Dockerfile
 * @param {{hasDockerignore?: boolean, projectFiles?: string[]}} [ctx]
 * @returns {{ok:boolean, findings:Array, score:number, stages:number, base:string|null}}
 */
function analyze(content, ctx) {
  const c = ctx || {};
  const text = String(content || '');
  const lines = text.split(/\r?\n/);
  const instructions = [];
  let current = null;
  for (const raw of lines) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const m = /^([A-Za-z]+)\s*(.*)$/.exec(line);
    if (!m) continue;
    const cmd = m[1].toUpperCase();
    if (current && /^(RUN|COPY|ADD|ENV|ARG|LABEL|VOLUME|EXPOSE|WORKDIR|USER|CMD|ENTRYPOINT|HEALTHCHECK)$/.test(current.cmd)
        && raw.endsWith('\\')) {
      current.text += ' ' + m[2];
      continue;
    }
    current = { cmd, text: m[2], line: raw };
    instructions.push(current);
  }

  const froms = instructions.filter((x) => x.cmd === 'FROM');
  const stages = froms.length;
  const base = froms.length ? froms[0].text.split(/\s+/)[0] : null;
  const findings = [];
  const add = (id, severity, message, fix) => findings.push({ id, severity, message, fix: fix || null });

  // 1. image de base
  if (!froms.length) {
    add('no-from', 'error', 'Aucune instruction FROM : ce n est pas un Dockerfile valide.', null);
  } else {
    const tagged = /:([A-Za-z0-9._-]+)$/.test(base || '');
    if (!tagged) add('base-untagged', 'warning', 'Image de base sans tag ("' + base + '") : le contenu changera sans que vous changiez le fichier.',
      'Fixer un tag precis, par exemple ' + base + ':1.0 ou un digest.');
    else if (/:latest$/i.test(base)) add('base-latest', 'warning', 'Image de base ":latest" : non reproductible.', 'Remplacer ":latest" par une version fixe.');
  }

  // 2. multi-etapes
  if (stages === 1) {
    add('single-stage', 'info', 'Une seule etape : les outils de construction restent dans l image finale.',
      'Separer build et execution (FROM ... AS build puis COPY --from=build).');
  }

  // 3. ordre des couches / cache
  const idxCopyAll = instructions.findIndex((x) => x.cmd === 'COPY' && /^\.\s/.test(x.text + ' ') || (x.cmd === 'COPY' && x.text.trim() === '. .'));
  const idxInstall = instructions.findIndex((x) => x.cmd === 'RUN' && /\b(npm (ci|install)|yarn|pnpm|pip install|poetry install|go mod download|mvn|gradle)\b/.test(x.text));
  if (idxInstall !== -1 && idxCopyAll !== -1 && idxCopyAll < idxInstall) {
    add('cache-order', 'warning', 'Le code est copie AVANT l installation des dependances : chaque modification de code invalide le cache d installation.',
      'Copier d abord le manifeste (package.json / requirements.txt...), installer, PUIS copier le reste.');
  }

  // 4. .dockerignore
  if (ctx.hasDockerignore === false) {
    add('no-dockerignore', 'warning', 'Aucun .dockerignore : node_modules, .git et les fichiers locaux partent dans le contexte de construction.',
      'Creer un .dockerignore (node_modules, .git, dist, *.log...).');
  }

  // 5. utilisateur non root
  const users = instructions.filter((x) => x.cmd === 'USER');
  if (!users.length) {
    add('root-user', 'warning', 'Aucune instruction USER : le conteneur tourne en root par defaut.',
      'Creer un utilisateur non privilegie et ajouter USER <nom> avant CMD.');
  } else if (/^root\b/i.test(users[users.length - 1].text.trim())) {
    add('root-user-explicit', 'warning', 'USER root explicite : le conteneur tourne en root.', 'Utiliser un utilisateur non privilegie.');
  }

  // 6. healthcheck
  if (!instructions.some((x) => x.cmd === 'HEALTHCHECK')) {
    add('no-healthcheck', 'info', 'Aucun HEALTHCHECK : Docker ne sait pas si le service repond.',
      'Ajouter HEALTHCHECK --interval=30s CMD <sonde>.');
  }

  // 7. apt
  const aptLines = instructions.filter((x) => x.cmd === 'RUN' && /apt-get\s+install/.test(x.text));
  for (const a of aptLines) {
    if (!/--no-install-recommends/.test(a.text)) {
      add('apt-recommends', 'info', 'apt-get install sans --no-install-recommends : paquets inutiles.', 'Ajouter --no-install-recommends.');
    }
    if (!/rm -rf \/var\/lib\/apt\/lists/.test(a.text)) {
      add('apt-lists', 'info', 'Les listes apt restent dans la couche : image plus lourde.', 'Ajouter "&& rm -rf /var/lib/apt/lists/*" dans la meme couche.');
    }
  }

  // 8. ADD
  const adds = instructions.filter((x) => x.cmd === 'ADD');
  if (adds.length) {
    add('use-add', 'info', 'ADD est utilise : il decompresse et accepte des URL (comportement implicite).',
      'Utiliser COPY, sauf pour une archive a decompresser volontairement.');
  }

  // 9. secrets
  for (const x of instructions) {
    const t = x.text || '';
    if (x.cmd === 'ENV' || x.cmd === 'ARG') {
      const keys = Array.from(t.matchAll(/([A-Za-z_][A-Za-z0-9_]*)\s*=/g)).map((m) => m[1]);
      for (const k of keys) {
        if (/(TOKEN|SECRET|PASSWORD|PASSWD|APIKEY|API_KEY|PRIVATE_KEY|CREDENTIAL)/i.test(k)) {
          add('secret-in-build', 'error', 'Secret en clair dans ' + x.cmd + ' (' + k + ') : il reste dans l image et son historique.',
            'Passer un secret d execution (--env-file, secret manager) ; ARG reste visible dans l historique.');
        }
      }
    }
  }

  // 10. npm install au lieu de npm ci
  for (const x of instructions) {
    if (x.cmd === 'RUN' && /\bnpm install\b/.test(x.text)) {
      add('npm-install', 'info', 'npm install dans une image : les versions installees ne sont pas celles du verrou.',
        'Utiliser npm ci (avec package-lock.json).');
    }
  }

  const weight = { error: 30, warning: 12, info: 4 };
  const penalty = findings.reduce((n, f) => n + (weight[f.severity] || 0), 0);
  const score = Math.max(0, 100 - penalty);
  return { ok: true, findings, score, stages, base, instructions: instructions.length };
}

/** Analyse du vrai fichier + contexte du projet. */
function analyzeProject(cwd, dockerfileName) {
  const file = path.resolve(cwd, dockerfileName || 'Dockerfile');
  if (!fs.existsSync(file)) return { ok: false, error: 'Dockerfile introuvable : ' + file };
  const content = fs.readFileSync(file, 'utf8');
  const ctx = { hasDockerignore: fs.existsSync(path.join(cwd, '.dockerignore')) };
  const res = analyze(content, ctx);
  return Object.assign(res, { file, content, has_dockerignore: ctx.hasDockerignore });
}

// ------------------------------------------------------------------ correction
/**
 * Construit un Dockerfile candidat deterministe pour une stack node/python.
 * Le resultat est du texte : il est affiche, diff-e, et ecrit seulement apres
 * approbation (voir la route).
 */
function propose(cwd, content) {
  const has = (f) => fs.existsSync(path.join(cwd, f));
  const pkg = (() => { try { return JSON.parse(fs.readFileSync(path.join(cwd, 'package.json'), 'utf8')); } catch (_) { return null; } })();
  const isNode = !!pkg || has('package.json');
  const isPython = !isNode && (has('requirements.txt') || has('pyproject.toml'));
  const port = isNode ? (Number(process.env.PORT) || 5000) : 6000;
  const ignores = ['node_modules', '.git', '.github', 'dist', 'build', 'coverage', '*.log', '.env', '.sudo-devops'];

  let candidate;
  if (isNode) {
    candidate = [
      '# Dockerfile propose par Sudo Studio (multi-etapes, utilisateur non root)',
      'FROM node:20-alpine AS build',
      'WORKDIR /app',
      'COPY package*.json ./',
      'RUN npm ci',
      'COPY . .',
      'RUN npm run build --if-present',
      '',
      'FROM node:20-alpine',
      'ENV NODE_ENV=production',
      'WORKDIR /app',
      'COPY package*.json ./',
      'RUN npm ci --omit=dev && npm cache clean --force',
      'COPY --from=build /app .',
      'RUN addgroup -S app && adduser -S app -G app',
      'USER app',
      'EXPOSE ' + port,
      'HEALTHCHECK --interval=30s --timeout=3s --retries=3 CMD wget -qO- http://127.0.0.1:' + port + '/health || exit 1',
      'CMD ["node", "server.js"]',
      '',
    ].join('\n');
  } else if (isPython) {
    candidate = [
      '# Dockerfile propose par Sudo Studio (multi-etapes, utilisateur non root)',
      'FROM python:3.11-slim AS build',
      'WORKDIR /app',
      'COPY requirements.txt .',
      'RUN pip install --no-cache-dir --prefix=/install -r requirements.txt',
      '',
      'FROM python:3.11-slim',
      'ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1',
      'WORKDIR /app',
      'COPY --from=build /install /usr/local',
      'COPY . .',
      'RUN useradd -m appuser && chown -R appuser /app',
      'USER appuser',
      'EXPOSE ' + port,
      'HEALTHCHECK --interval=30s --timeout=3s --retries=3 CMD python -c "import urllib.request,sys; sys.exit(0 if urllib.request.urlopen(\'http://127.0.0.1:' + port + '/health\', timeout=2).status < 500 else 1)"',
      'CMD ["python", "server.py"]',
      '',
    ].join('\n');
  } else {
    return { ok: false, error: 'stack non reconnue (ni package.json ni requirements.txt) : aucun Dockerfile propose, rien n est invente' };
  }

  const diff = diffLines(content, candidate);
  return {
    ok: true,
    stack: isNode ? 'node' : 'python',
    candidate,
    diff,
    stats: diffStat(diff),
    dockerignore: ignores,
    note: 'Le Dockerfile candidat est une proposition deterministe, pas une optimisation mesuree : ' +
      'la taille n est affirmee qu apres deux constructions reelles (route /api/devops/dockerfile/measure).',
  };
}

// ------------------------------------------------------------------ mesure
/**
 * Mesure la taille d une image construite depuis un Dockerfile donne.
 * @returns {Promise<{ok, measured:boolean, size_bytes?:number, error?:string, runId?:string}>}
 */
async function measure(o) {
  const opts = o || {};
  const cwd = opts.cwd;
  const docker = await pcTools.detect('docker');
  if (!docker.present) return { ok: false, measured: false, error: 'Docker absent : taille non mesuree' };
  const tag = String(opts.tag || 'sudo-devops-measure:' + Date.now());
  const df = opts.dockerfile ? path.resolve(cwd, opts.dockerfile) : path.resolve(cwd, 'Dockerfile');
  if (!fs.existsSync(df)) return { ok: false, measured: false, error: 'Dockerfile introuvable : ' + df };

  const build = await runner.run({
    tool: 'docker',
    args: ['build', '-t', tag, '-f', df, '.'],
    cwd,
    timeoutMs: opts.timeoutMs || 20 * 60 * 1000,
    action: 'dockerfile.measure.build',
    user: opts.user,
  });
  if (!build.ok) {
    return { ok: false, measured: false, error: 'construction en echec (taille non mesuree)',
      build_run_id: build.runId, build_tail: build.tail };
  }
  const inspect = await runner.run({
    tool: 'docker',
    args: ['image', 'inspect', tag, '--format', '{{.Size}}'],
    cwd,
    action: 'dockerfile.measure.inspect',
    user: opts.user,
  });
  const bytes = Number(String(inspect.stdout || '').trim());
  if (!inspect.ok || !Number.isFinite(bytes)) {
    return { ok: false, measured: false, error: 'taille illisible apres construction', build_run_id: build.runId };
  }
  return {
    ok: true, measured: true, size_bytes: bytes, size_mb: Math.round((bytes / 1048576) * 10) / 10,
    tag, build_run_id: build.runId, dockerfile: df,
  };
}

/** Ecrit le Dockerfile candidat dans le projet (dossier .sudo-devops) pour la mesure. */
function writeCandidate(cwd, candidate) {
  const dir = path.join(cwd, DOSSIER_PROPOSE);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'Dockerfile.proposed');
  fs.writeFileSync(file, candidate, 'utf8');
  return file;
}

module.exports = { analyze, analyzeProject, propose, measure, writeCandidate, diffLines, diffStat, DOSSIER_PROPOSE };
