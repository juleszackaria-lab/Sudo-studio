#!/usr/bin/env node
/**
 * SUDO STUDIO - P74-14 : UNE SEULE source pour le catalogue de modeles.
 *
 * Source unique : models-manifest.json (licence, editeur, pays, taille, SHA).
 * Ce script genere les artefacts qui en dependent, pour qu'aucune liste ne
 * puisse diverger :
 *   1. sudo-ai-extension/src/models/catalog.generated.js   (interface)
 *   2. backend/runtime/server.enterprise.py  (bloc MODEL_CATALOGUE entre
 *      marqueurs)                                            (telechargement)
 *   3. THIRD_PARTY_NOTICES.md                                (obligations)
 *
 * Usage :
 *   node scripts/ci/gen-model-catalog.js          # (re)genere
 *   node scripts/ci/gen-model-catalog.js --check  # verifie sans ecrire (CI)
 *
 * Regles :
 *   - un modele `selectable: false` (licence non verifiee, usage non commercial)
 *     n'est JAMAIS propose au telechargement, mais reste documente ;
 *   - aucune valeur inventee : ce qui n'est pas mesure est ecrit "NON MESURE".
 *
 * ASCII only.
 */
'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const MANIFEST = path.join(ROOT, 'models-manifest.json');
const EXT_OUT = path.join(ROOT, 'sudo-ai-extension', 'src', 'models', 'catalog.generated.js');
const PY = path.join(ROOT, 'backend', 'runtime', 'server.enterprise.py');
const NOTICES = path.join(ROOT, 'THIRD_PARTY_NOTICES.md');
const BEGIN = '# BEGIN MODEL_CATALOGUE (genere depuis models-manifest.json - ne pas editer)';
const END = '# END MODEL_CATALOGUE';

const check = process.argv.indexOf('--check') !== -1;

function readManifest() {
  const m = JSON.parse(fs.readFileSync(MANIFEST, 'utf8'));
  if (!Array.isArray(m.models)) throw new Error('models-manifest.json : "models" absent');
  return m;
}

function gb(bytes) {
  return Number.isFinite(bytes) && bytes > 0 ? Math.round((bytes / 1e9) * 10) / 10 : null;
}

/** Entree d'interface (une par modele, licence et editeur TOUJOURS presents). */
function uiEntry(m) {
  return {
    id: m.id,
    name: m.label || m.id,
    publisher: m.publisher || 'inconnu',
    license: m.license_spdx || 'NON VERIFIEE',
    licenseUrl: m.license_url || null,
    commercialUse: m.commercial_use === true ? true : (m.commercial_use === false ? false : null),
    sizeGb: gb(m.file_bytes),
    ramGb: Number.isFinite(m.ram_min_mb) ? Math.round((m.ram_min_mb / 1024) * 10) / 10 : null,
    // Aucune valeur inventee : "NON MESURE" quand la donnee n'existe pas.
    ramNote: m.ram_note || 'NON MESURE',
    type: 'gguf',
    file: m.file || null,
    recommended: m.default === true,
    selectable: m.selectable !== false,
    blockedReason: m.blocked_reason || null,
    obligations: m.obligations || null,
  };
}

function genExtension(list) {
  const head = '// GENERE par scripts/ci/gen-model-catalog.js depuis models-manifest.json.\n' +
    '// Ne pas editer a la main : lancer `node scripts/ci/gen-model-catalog.js`.\n' +
    "'use strict';\n\n";
  return head + 'module.exports = ' + JSON.stringify(list, null, 2) + ';\n';
}

function genPython(list) {
  const lines = list.filter((m) => m.selectable).map((m) => {
    const desc = (m.name + ' - ' + m.publisher + ' - licence ' + m.license).replace(/"/g, '\\"');
    return '    {\n' +
      '        "id":          "' + m.id + '",\n' +
      '        "name":        "' + String(m.name).replace(/"/g, '\\"') + '",\n' +
      '        "filename":    ' + (m.file ? '"' + m.file + '"' : 'None') + ',\n' +
      '        "size_gb":     ' + (m.sizeGb === null ? 'None' : m.sizeGb) + ',\n' +
      '        "ram_gb":      ' + (m.ramGb === null ? 'None' : m.ramGb) + ',\n' +
      '        "type":        "gguf",\n' +
      '        "license":     "' + m.license + '",\n' +
      '        "publisher":   "' + String(m.publisher).replace(/"/g, '\\"') + '",\n' +
      '        "description": "' + desc + '",\n' +
      '        "recommended": ' + (m.recommended ? 'True' : 'False') + ',\n' +
      '    },';
  });
  return BEGIN + '\nMODEL_CATALOGUE = [\n' + lines.join('\n') + '\n]\n' + END;
}

function genNotices(manifest, list) {
  const out = [];
  out.push('# THIRD_PARTY_NOTICES');
  out.push('');
  out.push('Genere depuis `models-manifest.json` par `scripts/ci/gen-model-catalog.js`.');
  out.push('Ne pas editer a la main. Version du catalogue : ' +
    ((manifest._meta && manifest._meta.catalog_version) || 'inconnue') + '.');
  out.push('');
  out.push('Sudo Studio ne redistribue AUCUN poids de modele : les modeles sont');
  out.push('telecharges par l utilisateur depuis leur editeur, sous la licence de');
  out.push('cet editeur. Les obligations ci-dessous sont celles que l editeur impose');
  out.push('a l utilisateur final.');
  out.push('');
  out.push('| Modele | Editeur | Licence | Usage commercial | Telechargeable dans le produit |');
  out.push('|---|---|---|---|---|');
  for (const m of list) {
    out.push('| ' + m.name.replace(/\|/g, '/') + ' | ' + m.publisher + ' | ' + m.license +
      ' | ' + (m.commercialUse === true ? 'oui' : (m.commercialUse === false ? 'NON' : 'non verifie')) +
      ' | ' + (m.selectable ? 'oui' : 'non (' + (m.blockedReason || 'non verifiee') + ')') + ' |');
  }
  out.push('');
  out.push('## Attributions exigees par les licences');
  for (const m of list) {
    if (!m.obligations) continue;
    out.push('');
    out.push('- **' + m.name + '** (' + m.publisher + ', ' + m.license + ') : ' + m.obligations);
    if (m.licenseUrl) out.push('  Licence : ' + m.licenseUrl);
  }
  const removed = (manifest._meta && manifest._meta.removed) || [];
  if (removed.length) {
    out.push('');
    out.push('## Modeles retires du catalogue');
    for (const r of removed) out.push('- ' + r);
  }
  out.push('');
  return out.join('\n');
}

function main() {
  const manifest = readManifest();
  const list = manifest.models.map(uiEntry);
  const files = [
    { file: EXT_OUT, content: genExtension(list) },
    { file: NOTICES, content: genNotices(manifest, list) },
  ];

  // bloc Python : on remplace entre marqueurs, ou on insere apres la liste si
  // les marqueurs n'existent pas encore.
  const py = fs.readFileSync(PY, 'utf8');
  let pyOut = py;
  const i = py.indexOf(BEGIN);
  const j = py.indexOf(END);
  const pyBlock = genPython(list);
  if (i !== -1 && j !== -1) {
    pyOut = py.slice(0, i) + pyBlock + py.slice(j + END.length);
  } else {
    const anchor = 'MODEL_CATALOGUE = [';
    const k = py.indexOf(anchor);
    if (k === -1) throw new Error('server.enterprise.py : MODEL_CATALOGUE introuvable');
    // fin de la liste : premiere ligne "]" seule apres l ancre
    const endIdx = py.indexOf('\n]\n', k);
    if (endIdx === -1) throw new Error('server.enterprise.py : fin de MODEL_CATALOGUE introuvable');
    pyOut = py.slice(0, k) + pyBlock + py.slice(endIdx + 3);
  }
  files.push({ file: PY, content: pyOut });

  let drift = 0;
  for (const f of files) {
    const before = fs.existsSync(f.file) ? fs.readFileSync(f.file, 'utf8') : null;
    if (before !== f.content) {
      drift += 1;
      if (!check) fs.writeFileSync(f.file, f.content);
    }
  }
  const rel = (p) => path.relative(ROOT, p);
  if (check) {
    if (drift) {
      console.log('CATALOGUE DESYNCHRONISE (' + drift + ' fichier(s)) : lancer node scripts/ci/gen-model-catalog.js');
      process.exit(1);
    }
    console.log('CATALOGUE EN PHASE (' + list.length + ' modeles, ' + rel(MANIFEST) + ')');
    process.exit(0);
  }
  console.log('catalogue genere : ' + list.length + ' modeles, ' + drift + ' fichier(s) mis a jour');
  for (const f of files) console.log('  ' + rel(f.file));
}

main();
