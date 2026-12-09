#!/usr/bin/env node
/**
 * H1-A : liste noire des dependances de PRODUCTION.
 *
 * Pourquoi : l'audit 7.2 a trouve `firebase-admin` en dependance de production
 * du backend alors qu'aucun fichier ne le require() (le seul consommateur,
 * backend/config/firebase.js, n'etait appele nulle part). 187 paquets
 * etaient ainsi embarques pour rien, et un SDK cloud dans un produit qui
 * promet "zero telemetrie" est une contradiction.
 *
 * Ce controle echoue (code 1) si :
 *   - un package.json (hors node_modules / fixtures de banc) declare une
 *     dependance de production ou optionnelle de la liste noire ;
 *   - le code (backend, sudo-agent/src, sudo-ai-extension/src) require()
 *     un de ces modules.
 *
 * Rapide (< 1 s), sans reseau, sans nouvelle suite : appele par la CI
 * (workflow 00 et workflow 01 avant la construction de backend.exe).
 *
 * ASCII only.
 */
'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..', '..');

// Motifs interdits en PRODUCTION. Volontairement larges : un SDK cloud ou
// d'analyse qui revient sous un autre nom doit casser la construction.
const BANNED = [
  'firebase',
  'firebase-admin',
  '@google-cloud',
  'googleapis',
  'google-auth-library',
  'mixpanel',
  'segment',
  'analytics-node',
  '@segment/',
  'amplitude',
  'posthog-node',
  'posthog-js',
  '@sentry/',
  'sentry-expo',
  'newrelic',
  'dd-trace',
  'datadog',
  '@bugsnag/',
  'rollbar',
  'heap',
  'fullstory',
];

function bannedName(name) {
  const n = String(name || '').toLowerCase();
  for (const b of BANNED) {
    if (n === b || n.startsWith(b.endsWith('/') ? b : b + '/') || (b.indexOf('*') !== -1 && n.indexOf(b) === 0)) return b;
  }
  return null;
}

function walk(dir, out, depth) {
  if (depth > 6) return out;
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { return out; }
  for (const e of entries) {
    if (e.name === 'node_modules' || e.name === '.git' || e.name === 'dist' || e.name === 'out') continue;
    const full = path.join(dir, e.name);
    if (e.isDirectory()) {
      // les fixtures de banc (bench/fixtures) ne sont pas livrees : hors champ.
      if (full === path.join(ROOT, 'bench', 'fixtures')) continue;
      walk(full, out, depth + 1);
    } else if (e.name === 'package.json') {
      out.push(full);
    }
  }
  return out;
}

const problems = [];

// 1. package.json : dependances declarees.
const pkgs = walk(ROOT, [], 0);
for (const file of pkgs) {
  let j;
  try { j = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (_) { continue; }
  for (const field of ['dependencies', 'optionalDependencies']) {
    const deps = j[field] || {};
    for (const name of Object.keys(deps)) {
      const hit = bannedName(name);
      if (hit) problems.push('DEPENDANCE ' + path.relative(ROOT, file) + ' : ' + field + ' "' + name + '" (motif "' + hit + '")');
    }
  }
}

// 2. code livre : require() d'un module interdit.
const CODE_DIRS = ['backend', 'sudo-agent/src', 'sudo-ai-extension/src', 'sudo-ai-extension/media'];
const REQUIRE_RE = /require\(\s*['"]([^'"]+)['"]\s*\)/g;
function scanCode(dir) {
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { return; }
  for (const e of entries) {
    if (e.name === 'node_modules' || e.name === 'dist') continue;
    const full = path.join(dir, e.name);
    if (e.isDirectory()) { scanCode(full); continue; }
    if (!/\.(js|cjs|mjs|jsx)$/.test(e.name)) continue;
    let text;
    try { text = fs.readFileSync(full, 'utf8'); } catch (_) { continue; }
    let m;
    REQUIRE_RE.lastIndex = 0;
    while ((m = REQUIRE_RE.exec(text)) !== null) {
      const mod = m[1];
      if (mod.startsWith('.') || mod.startsWith('/')) continue;
      const bare = mod.startsWith('@') ? mod.split('/').slice(0, 2).join('/') : mod.split('/')[0];
      const hit = bannedName(bare);
      if (hit) problems.push('CODE ' + path.relative(ROOT, full) + ' : require("' + mod + '") (motif "' + hit + '")');
    }
  }
}
for (const d of CODE_DIRS) scanCode(path.join(ROOT, d));

if (problems.length === 0) {
  console.log('[OK] aucune dependance cloud/analyse en production (' + BANNED.length + ' motifs surveilles, ' + pkgs.length + ' package.json lus)');
  process.exit(0);
}
console.log('[FAIL] ' + problems.length + ' dependance(s) interdite(s) :');
for (const p of problems) console.log('  - ' + p);
console.log('');
console.log('Correction : retirer la dependance (npm uninstall) et le code qui la require(),');
console.log('ou la deplacer dans un outil de banc NON livre (bench/), jamais dans le produit.');
process.exit(1);
