#!/usr/bin/env node
/**
 * H1-E3 (audit 7.1) : une seule version produit.
 *
 * Avant (verifie) : installer.iss disait 5.0.0, sudo-ai-extension/package.json
 * 2.1.0, backend/version.json 1.0.0-enterprise, start.bat n'affichait rien,
 * et le manifeste de build relisait installer.iss. Quatre endroits, donc
 * quatre verites possibles.
 *
 * Apres : `version.json` (racine) est la source. Ce script recopie la version
 * dans les fichiers livres qui ne savent pas lire du JSON (Inno Setup, batch)
 * et genere un module pour l'extension. `--check` echoue si l'un diverge.
 *
 * Ce script NE touche PAS aux versions des composants (extension 2.1.0,
 * backend 1.0.0) : ce sont des versions de composant, pas la version produit.
 *
 * Usage :
 *   node scripts/ci/sync-version.js          # ecrit/actualise
 *   node scripts/ci/sync-version.js --check  # echoue si divergence
 *
 * ASCII only.
 */
'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..', '..');
const VERSION_FILE = path.join(ROOT, 'version.json');

function readVersion() {
  const j = JSON.parse(fs.readFileSync(VERSION_FILE, 'utf8'));
  const v = String(j.version || '').trim();
  if (!/^[0-9]+\.[0-9]+\.[0-9]+([-.][0-9A-Za-z.]+)?$/.test(v)) throw new Error('version.json : version invalide "' + v + '"');
  return { version: v, product: j.product || 'Sudo Studio', channel: j.channel || 'stable' };
}

const TARGETS = [
  {
    file: 'installer.iss',
    read: (s) => { const m = /#define MyAppVersion\s+"([^"]+)"/.exec(s); return m ? m[1] : null; },
    write: (s, v) => s.replace(/#define MyAppVersion\s+"[^"]*"/, '#define MyAppVersion      "' + v + '"'),
  },
  {
    file: 'start.bat',
    read: (s) => { const m = /set "SUDO_VERSION=([^"]*)"/.exec(s); return m ? m[1] : null; },
    write: (s, v) => {
      if (/set "SUDO_VERSION=([^"]*)"/.test(s)) return s.replace(/set "SUDO_VERSION=([^"]*)"/, 'set "SUDO_VERSION=' + v + '"');
      return s.replace('set "SUDO_PRODUCT=1"', 'set "SUDO_PRODUCT=1"\nset "SUDO_VERSION=' + v + '"');
    },
  },
  {
    file: 'sudo-ai-extension/src/productVersion.js',
    read: (s) => { const m = /PRODUCT_VERSION = '([^']+)'/.exec(s); return m ? m[1] : null; },
    write: (s, v, meta) => renderModule(v, meta),
  },
];

function renderModule(v, meta) {
  return [
    '// GENERE par scripts/ci/sync-version.js depuis version.json (H1-E3).',
    '// Ne pas editer a la main : lancer le script.',
    "'use strict';",
    '',
    "const PRODUCT_NAME = '" + String(meta.product).replace(/'/g, "\\'") + "';",
    "const PRODUCT_VERSION = '" + v + "';",
    "const PRODUCT_CHANNEL = '" + String(meta.channel) + "';",
    '',
    'module.exports = { PRODUCT_NAME, PRODUCT_VERSION, PRODUCT_CHANNEL };',
    '',
  ].join('\n');
}

function main() {
  const check = process.argv.indexOf('--check') !== -1;
  let meta;
  try { meta = readVersion(); } catch (e) { console.log('[FAIL] ' + e.message); process.exit(1); }
  const v = meta.version;
  let drift = 0;
  for (const t of TARGETS) {
    const full = path.join(ROOT, t.file);
    let text = '';
    try { text = fs.readFileSync(full, 'utf8'); } catch (_) { text = ''; }
    const current = t.read(text);
    if (current === v) { console.log('[OK] ' + t.file + ' = ' + v); continue; }
    if (check) {
      console.log('[FAIL] ' + t.file + ' = ' + (current === null ? 'absent' : current) + ' ; version.json = ' + v);
      drift++;
      continue;
    }
    const next = t.write(text, v, meta);
    if (!next || next === text) {
      console.log('[FAIL] ' + t.file + ' : point d insertion introuvable (le fichier a change de forme ?)');
      drift++;
      continue;
    }
    fs.writeFileSync(full, next);
    console.log('[ECRIT] ' + t.file + ' = ' + v);
  }
  if (drift > 0) {
    console.log('');
    console.log('Correction : node scripts/ci/sync-version.js  (puis committer)');
    process.exit(1);
  }
  console.log('[OK] version produit ' + v + ' partout (' + (check ? 'verification' : 'synchronisation') + ')');
}

main();
