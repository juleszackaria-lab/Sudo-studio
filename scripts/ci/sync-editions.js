#!/usr/bin/env node
/**
 * H1-E (audit 7.1) : une seule table d'editions.
 *
 * Avant : la table des editions existait TROIS fois - backend/src/license/
 * license.js, sudo-ai-extension/src/license/license.js et la table du keygen
 * (depot packager). Identiques a la main, donc identiques jusqu'au jour ou
 * l'une bouge : une cle vendue "team" peut alors deverrouiller autre chose
 * cote client.
 *
 * Apres : `editions.json` a la racine est la SEULE source. Les copies
 * `backend/editions.json` et `sudo-ai-extension/editions.json` sont
 * generees par ce script et lues par le code a l'execution.
 *
 * Usage :
 *   node scripts/ci/sync-editions.js          # ecrit les copies
 *   node scripts/ci/sync-editions.js --check  # echoue si une copie diverge
 *
 * ASCII only.
 */
'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..', '..');
const SRC = path.join(ROOT, 'editions.json');
const COPIES = [
  path.join(ROOT, 'backend', 'editions.json'),
  // DANS src/ : c'est le seul dossier que toutes les mises en page livrent
  // (extension installee, .vsix, banc de rendu). Une copie a la racine de
  // l'extension manquait dans l'extension "live" du paquet -> activation
  // impossible. Constate par la fumee du paquet, corrige ici.
  path.join(ROOT, 'sudo-ai-extension', 'src', 'editions.json'),
];

// Comparaison INSENSIBLE aux fins de ligne : sur Windows, git checkout peut
// convertir les copies en CRLF (core.autocrlf). Sans cela, la verification
// echoue sur le runner alors que le contenu est identique - constate en CI.
function lf(text) { return String(text == null ? '' : text).replace(/\r\n/g, '\n'); }

function normalise(payload) {
  // On ne compare que ce qui compte : l'ordre et les caracteristiques.
  const order = Array.isArray(payload.order) ? payload.order.slice() : Object.keys(payload.editions || {});
  const editions = {};
  for (const id of order) {
    const e = (payload.editions || {})[id] || {};
    editions[id] = { label: String(e.label || id), features: (e.features || []).slice() };
  }
  return JSON.stringify({ schema: payload.schema || 1, order, editions }, null, 1) + '\n';
}

function main() {
  const check = process.argv.indexOf('--check') !== -1;
  let payload;
  try {
    payload = JSON.parse(fs.readFileSync(SRC, 'utf8'));
  } catch (e) {
    console.log('[FAIL] editions.json illisible : ' + e.message);
    process.exit(1);
  }
  const canon = normalise(payload);
  let drift = 0;
  for (const dest of COPIES) {
    const rel = path.relative(ROOT, dest);
    let current = null;
    try { current = lf(fs.readFileSync(dest, 'utf8')); } catch (_) { current = null; }
    if (current === canon) { console.log('[OK] ' + rel + ' identique a editions.json'); continue; }
    if (check) {
      console.log('[FAIL] ' + rel + ' diverge de editions.json' + (current === null ? ' (fichier absent)' : ''));
      drift++;
      continue;
    }
    fs.writeFileSync(dest, canon, 'utf8');
    console.log('[ECRIT] ' + rel + ' regenere depuis editions.json');
  }
  if (check && drift > 0) {
    console.log('');
    console.log('Correction : node scripts/ci/sync-editions.js  (puis committer les copies)');
    process.exit(1);
  }
  const n = (payload.order || Object.keys(payload.editions || {})).length;
  console.log('[OK] editions : ' + n + ' editions (' + (check ? 'verification' : 'synchronisation') + ')');
}

main();
