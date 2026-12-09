#!/usr/bin/env node
/**
 * SUDO STUDIO - E4-9 : export et VERIFICATION du journal d'audit.
 *
 *   node scripts/audit-export.js --home <dossier> --sortie <fichier>
 *   node scripts/audit-export.js --dossier <dossier des journaux> --sortie <fichier>
 *   node scripts/audit-export.js --verify <fichier>
 *
 * --sortie sans argument ecrit l'export sur la sortie standard.
 * --verify refait la chaine SHA-256 : sortie 0 si intacte, 1 si une entree a
 * ete modifiee ou supprimee (le numero exact est affiche).
 *
 * Aucun reseau, aucune dependance. ASCII only.
 */
'use strict';

const path = require('path');
const auditChain = require(path.join(__dirname, '..', 'sudo-agent', 'src', 'auditChain.js'));

function arg(nom) {
  const i = process.argv.indexOf('--' + nom);
  if (i === -1) return null;
  const v = process.argv[i + 1];
  if (!v || v.startsWith('--')) return '';
  return v;
}
function drapeau(nom) { return process.argv.indexOf('--' + nom) !== -1; }

const verification = arg('verify');
if (verification !== null) {
  const r = auditChain.verifier(verification);
  console.log((r.ok ? 'OK   ' : 'ECHEC') + ' - ' + r.raison);
  console.log('entrees=' + r.entrees + ' modifiees=' + JSON.stringify(r.modifiees)
    + ' supprimees=' + JSON.stringify(r.supprimees));
  process.exit(r.ok ? 0 : 1);
}

const sortie = arg('sortie');
const home = arg('home');
const dossier = arg('dossier');
const r = auditChain.exporter({ home: home || undefined, dossier: dossier || undefined });
if (r.entrees === 0 && r.source === 'aucune') {
  console.log('aucun journal trouve (ni agent.jsonl ni agent.log)' +
    (dossier ? ' dans ' + dossier : home ? ' sous ' + home : '') + ' : rien a exporter.');
  process.exit(2);
}
if (sortie === null) {
  process.stdout.write(r.texte);
  process.exit(0);
}
const w = auditChain.ecrireExport({ home: home || undefined, dossier: dossier || undefined, sortie: sortie });
if (!w.ok) {
  console.log('ECHEC - ' + (w.error || w.code));
  process.exit(1);
}
console.log('OK - export ecrit : ' + w.fichier + ' (' + w.lignes + ' entree(s), source ' + w.source + ')');
console.log('queue=' + w.queue);
console.log('verification : node scripts/audit-export.js --verify ' + w.fichier);
