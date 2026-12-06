#!/usr/bin/env node
/**
 * E1-3 : verificateur du manifeste de build d un paquet INSTALLE.
 *
 * Regle du produit : un paquet sans manifeste n est pas un paquet. Sans lui,
 * agent.log affiche "commit: agent=inconnu backend=inconnu runtime=inconnu |
 * manifest=absent" et personne ne peut dire quel code tourne chez l utilisateur.
 *
 * Ce verificateur est portable (Node seul, aucune dependance) pour pouvoir
 * tourner :
 *   - dans la fumee du paquet (Windows, le paquet embarque Node/Electron) ;
 *   - dans les tests unitaires (`backend/tests/test-e1-3.js`) ;
 *   - a la main sur un paquet installe : node scripts/ci/verify-build-manifest.js "C:\Program Files\Sudo Studio"
 *
 * Controles (chacun bloquant) :
 *   1. build-manifest.json present a la racine du paquet ;
 *   2. version, date et built_at (ISO) presents ;
 *   3. sudo_studio_commit = SHA COMPLET de 40 caracteres ;
 *   4. components.agent.commit, .backend.commit, .runtime.commit = SHA complets
 *      de 40 caracteres (le code agent, le backend et le runtime livres) ;
 *   5. chaque composant est coherent avec la reference du paquet (commit ou
 *      equivalent_to declare par le pack, regle P71).
 *
 * Sortie : une ligne par controle, puis un resume ; exit 1 des le premier
 * echec (aucun faux vert). ASCII only.
 */
'use strict';

const fs = require('fs');
const path = require('path');

const SHA40 = /^[0-9a-f]{40}$/;
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/;

function verify(dir) {
  const out = { ok: false, checks: [], dir: dir };
  const add = (name, ok, detail) => { out.checks.push({ name: name, ok: !!ok, detail: detail }); return ok; };
  const file = path.join(dir, 'build-manifest.json');
  if (!fs.existsSync(file)) {
    add('manifest-present', false, 'absent : ' + file);
    return out;
  }
  let mf = null;
  try {
    mf = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  } catch (e) {
    add('manifest-readable', false, e && e.message);
    return out;
  }
  add('manifest-present', true, file);
  add('manifest-readable', true, 'json ok');
  add('version', !!mf.version, String(mf.version || ''));
  add('date', !!(mf.date && ISO.test(String(mf.date))), String(mf.date || ''));
  add('built_at', !!(mf.built_at && ISO.test(String(mf.built_at))), String(mf.built_at || ''));
  add('sudo_studio_commit', SHA40.test(String(mf.sudo_studio_commit || '')), String(mf.sudo_studio_commit || ''));
  const comps = mf.components || {};
  for (const k of ['agent', 'backend', 'runtime']) {
    const c = comps[k] && comps[k].commit ? String(comps[k].commit) : '';
    add(k + '-commit-full-40', SHA40.test(c), c);
  }
  for (const k of ['agent', 'backend', 'runtime', 'extension']) {
    const c = comps[k] || {};
    const ref = String(mf.sudo_studio_commit || '');
    const okRef = (c.commit === ref) || (c.equivalent_to === ref);
    add(k + '-matches-reference', okRef, String(c.commit || '') + (c.equivalent_to ? ' -> ' + c.equivalent_to : ''));
  }
  out.ok = out.checks.every((c) => c.ok);
  out.manifest = mf;
  return out;
}

module.exports = { verify: verify, SHA40: SHA40 };

if (require.main === module) {
  const dir = process.argv[2] || process.cwd();
  const r = verify(dir);
  for (const c of r.checks) {
    console.log((c.ok ? 'ok   - ' : 'FAIL - ') + c.name + (c.detail ? ' :: ' + c.detail : ''));
  }
  if (r.ok) {
    const mf = r.manifest;
    console.log('MANIFESTE VALIDE : version=' + mf.version + ' built_at=' + mf.built_at +
      ' agent=' + mf.components.agent.commit + ' backend=' + mf.components.backend.commit +
      ' runtime=' + mf.components.runtime.commit);
    process.exit(0);
  }
  console.log('MANIFESTE INVALIDE : ' + r.checks.filter((c) => !c.ok).map((c) => c.name).join(', '));
  process.exit(1);
}
