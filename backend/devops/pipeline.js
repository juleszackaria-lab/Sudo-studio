/**
 * SUDO STUDIO - D1 : CI/CD (Enterprise).
 *
 * Ce module GENERE un fichier de pipeline et le VALIDE :
 *   - verification structurelle deterministe (aucune dependance YAML) :
 *     tabulations, indentation, cles racine, sections attendues ;
 *   - actionlint si l'outil est installe (vrai analyseur GitHub Actions).
 *
 * Ce qu'il ne fait pas, et le dit : il n'affirme JAMAIS qu'un pipeline
 * distant a tourne. Aucun appel a l'API GitHub/GitLab n'est fait ici.
 *
 * ASCII only.
 */
'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');
const pcTools = require('../utils/pcTools');

/** Type de projet detecte sur le disque (aucune supposition). */
function detectStack(cwd) {
  const has = (f) => fs.existsSync(path.join(cwd, f));
  let pkg = null;
  try { pkg = JSON.parse(fs.readFileSync(path.join(cwd, 'package.json'), 'utf8')); } catch (_) { pkg = null; }
  if (pkg) {
    const deps = Object.assign({}, pkg.dependencies, pkg.devDependencies);
    if (deps.next) return { type: 'node', flavour: 'nextjs', test: 'npm test', build: 'npm run build', dir: '.' };
    return { type: 'node', flavour: 'node', test: 'npm test', build: 'npm run build --if-present', dir: '.' };
  }
  if (has('requirements.txt') || has('pyproject.toml')) {
    return { type: 'python', flavour: 'python', test: 'pytest -q || true', build: 'python -m compileall .', dir: '.' };
  }
  if (has('go.mod')) return { type: 'go', flavour: 'go', test: 'go test ./...', build: 'go build ./...', dir: '.' };
  if (has('pom.xml')) return { type: 'java', flavour: 'maven', test: 'mvn -B test', build: 'mvn -B package -DskipTests', dir: '.' };
  if (has('pubspec.yaml')) return { type: 'dart', flavour: 'flutter', test: 'flutter test', build: 'flutter build web', dir: '.' };
  return { type: 'inconnu', flavour: 'generic', test: null, build: null, dir: '.' };
}

function githubActions(stack, opts) {
  const o = opts || {};
  const setup = stack.type === 'node'
    ? "      - uses: actions/setup-node@v4\n        with:\n          node-version: '20'\n          cache: 'npm'\n\n      - name: Installer les dependances\n        run: npm ci\n"
    : stack.type === 'python'
      ? "      - uses: actions/setup-python@v5\n        with:\n          python-version: '3.11'\n\n      - name: Installer les dependances\n        run: |\n          python -m pip install --upgrade pip\n          pip install -r requirements.txt\n"
      : "      - name: Preparer\n        run: echo 'adaptez cette etape a votre stack'\n";
  const tests = stack.test ? "      - name: Tests\n        run: " + stack.test + "\n" : '';
  const build = stack.build ? "      - name: Construction\n        run: " + stack.build + "\n" : '';
  const docker = o.withDocker === false ? '' : [
    '      - name: Construire l image Docker',
    '        run: docker build -t "' + (o.image || 'app') + ':${{ github.sha }}" .',
    '',
  ].join('\n');
  return {
    filename: '.github/workflows/ci.yml',
    content: [
      'name: CI',
      'on:',
      '  push:',
      '    branches: [ main ]',
      '  pull_request:',
      '',
      'jobs:',
      '  build:',
      '    runs-on: ubuntu-latest',
      '    steps:',
      '      - uses: actions/checkout@v4',
      '',
      setup,
      tests,
      build,
      docker,
    ].filter((x) => x !== '').join('\n').replace(/\n{3,}/g, '\n\n'),
  };
}

function gitlabCi(stack, opts) {
  const o = opts || {};
  const image = stack.type === 'node' ? 'node:20' : (stack.type === 'python' ? 'python:3.11' : 'alpine:3.20');
  const install = stack.type === 'node' ? 'npm ci' : (stack.type === 'python' ? 'pip install -r requirements.txt' : 'true');
  const test = stack.test || 'true';
  const build = stack.build || 'true';
  const docker = o.withDocker === false ? '' :
    '\ndocker:\n  stage: build\n  image: docker:27\n  services:\n    - docker:27-dind\n  script:\n    - docker build -t "' + (o.image || 'app') + ':$CI_COMMIT_SHA" .\n';
  return {
    filename: '.gitlab-ci.yml',
    content: [
      'stages:',
      '  - test',
      '  - build',
      '',
      'image: ' + image,
      '',
      'test:',
      '  stage: test',
      '  script:',
      '    - ' + install,
      '    - ' + test,
      '',
      'build:',
      '  stage: build',
      '  script:',
      '    - ' + build,
      docker,
    ].join('\n'),
  };
}

/** Verification structurelle d'un YAML de pipeline (deterministe, sans lib). */
function validateText(content, flavour) {
  const errors = [];
  const warnings = [];
  const lines = String(content || '').split(/\r?\n/);

  lines.forEach((line, i) => {
    const n = i + 1;
    if (/\t/.test(line)) errors.push('ligne ' + n + ' : tabulation interdite en YAML');
    if (/^\s+$/.test(line) && line.length) warnings.push('ligne ' + n + ' : espaces seuls');
    const deplacement = line.length - line.trimStart().length;
    if (line.trim() && deplacement % 2 !== 0 && flavour !== 'gitlab') {
      warnings.push('ligne ' + n + ' : indentation impaire (' + deplacement + ' espaces)');
    }
    if (/^[A-Za-z0-9_-]+\s*:\s*[^"'\[{].*:\s/.test(line) && !/^\s/.test(line)) {
      warnings.push('ligne ' + n + ' : valeur contenant ":" non quotee');
    }
  });

  const roots = [];
  for (const line of lines) {
    const m = /^([A-Za-z_][A-Za-z0-9_-]*)\s*:/.exec(line);
    if (m) {
      if (roots.includes(m[1])) errors.push('cle racine dupliquee : ' + m[1]);
      roots.push(m[1]);
    }
  }

  if (flavour === 'github') {
    if (!roots.includes('on') && !roots.includes('"on"')) errors.push('section "on:" absente');
    if (!roots.includes('jobs')) errors.push('section "jobs:" absente');
    const jobsIdx = lines.findIndex((l) => /^jobs\s*:/.test(l));
    if (jobsIdx !== -1 && !lines.slice(jobsIdx + 1).some((l) => /^\s{2}[A-Za-z0-9_-]+\s*:/.test(l))) {
      errors.push('aucun job declare sous "jobs:"');
    }
    if (!/runs-on\s*:/.test(content)) warnings.push('aucun "runs-on:" : chaque job doit declarer une machine');
  }
  if (flavour === 'gitlab') {
    if (!roots.includes('stages')) errors.push('section "stages:" absente');
    if (!/(^|\n)script\s*:/m.test(content)) errors.push('aucun "script:" : pipeline inutilisable');
  }
  return { ok: errors.length === 0, errors, warnings, checked_lines: lines.length };
}

/** actionlint si present (vrai analyseur, sur fichier temporaire). */
async function actionlint(content) {
  const tool = await pcTools.detect('actionlint');
  if (!tool.present) {
    return { ok: null, available: false, reason: 'actionlint absent : verification structurelle seulement' };
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sudo-gha-'));
  const file = path.join(dir, 'ci.yml');
  fs.writeFileSync(file, content, 'utf8');
  const r = await pcTools.execFileSafe('actionlint', ['-no-color', file], { timeoutMs: 20000 });
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) { /* ignore */ }
  return {
    ok: r.code === 0, available: true,
    output: String(r.stdout || '') + String(r.stderr || ''),
  };
}

/**
 * Genere + valide. Rien n'est ecrit sur le disque : le fichier est rendu a
 * l'appelant, qui l'ecrit avec approbation (diff) comme les autres fichiers.
 */
async function generate(o) {
  const opts = o || {};
  const cwd = opts.cwd;
  const stack = opts.stack ? { type: opts.stack, flavour: opts.stack, test: opts.test || null, build: opts.build || null } : detectStack(cwd);
  const flavourName = String(opts.platform || 'github') === 'gitlab' ? 'gitlab' : 'github';
  const gen = flavourName === 'gitlab' ? gitlabCi(stack, opts) : githubActions(stack, opts);
  const v = validateText(gen.content, flavourName);
  const lint = flavourName === 'github' ? await actionlint(gen.content) : { ok: null, available: false, reason: 'actionlint ne couvre que GitHub Actions' };
  return {
    ok: v.ok,
    platform: flavourName,
    filename: gen.filename,
    content: gen.content,
    stack,
    validation: v,
    linter: lint,
    note: 'Ce fichier n a PAS ete execute : aucun pipeline distant n a tourne. ' +
      'La validation porte sur le fichier lui-meme' + (lint.available ? ' (actionlint inclus)' : '') + '.',
  };
}

module.exports = { detectStack, githubActions, gitlabCi, validateText, actionlint, generate };
