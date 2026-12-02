#!/usr/bin/env node
/**
 * SUDO STUDIO - P73-C : ROUTAGE PLATEFORME (60 phrases FR/EN).
 *
 * Verifie trois choses, sans modele et sans reseau :
 *   1. chaque phrase de plateforme part vers le BON outil ;
 *   2. le VERBE D'OPERATION l'emporte sur le domaine ("montre l analyse" =
 *      lire, "relance l analyse" = lancer) ;
 *   3. rien de ce qui appartient au chemin rapide fichier (supprime/lis/cree),
 *      a l'audit de securite ou a une question de code n'est capture.
 *
 * ASCII only. Duree attendue : < 1 s.
 */
'use strict';

const path = require('path');
const plat = require(path.join(__dirname, '..', '..', 'sudo-agent', 'src', 'p70', 'platform-route.js'));

let pass = 0;
const fails = [];
function check(name, cond, detail) {
  if (cond) { pass += 1; }
  else { fails.push(name + (detail ? ' :: ' + detail : '')); console.log('FAIL ' + name + (detail ? ' :: ' + detail : '')); }
}

// [phrase, outil attendu ou null si la plateforme ne doit PAS repondre]
const CASES = [
  // --- journaux (logs_read) -------------------------------------------------
  ['montre les journaux', 'logs_read'],
  ['affiche les logs', 'logs_read'],
  ['quelles erreurs dans les journaux', 'logs_read'],
  ['lis les logs de l agent', 'logs_read'],
  ['affiche les journaux d erreurs', 'logs_read'],
  ['show the logs', 'logs_read'],
  ['list the recent errors in the logs', 'logs_read'],
  ['what are the warnings in the logs', 'logs_read'],
  // --- devops (devops_read) -------------------------------------------------
  ['montre les pipelines devops', 'devops_read'],
  ['etat des pipelines', 'devops_read'],
  ['affiche le contenu devops', 'devops_read'],
  ['show the devops pipelines', 'devops_read'],
  ['verifie les pipelines ci', 'devops_read'],
  ['quel est l etat du dockerfile', 'devops_read'],
  // --- edition / licence (license_status) -----------------------------------
  ['quelle est mon edition', 'license_status'],
  ['affiche ma licence', 'license_status'],
  ['affiche mon abonnement', 'license_status'],
  ['what is my edition', 'license_status'],
  ['show my license', 'license_status'],
  ['quelles fonctions dans ma formule', 'license_status'],
  // --- extensions (extensions_list) -----------------------------------------
  ['montre les extensions installees', 'extensions_list'],
  ['liste mes extensions', 'extensions_list'],
  ['quels plugins sont actifs', 'extensions_list'],
  ['list the extensions', 'extensions_list'],
  ['show my skills and commands', 'extensions_list'],
  ['affiche les agents configures', 'extensions_list'],
  // --- runtime (runtime_status) ---------------------------------------------
  ['etat du runtime', 'runtime_status'],
  ['verifie si le moteur local repond', 'runtime_status'],
  ['montre le statut du runtime', 'runtime_status'],
  ['is the runtime up', 'runtime_status'],
  ['status of the local model', 'runtime_status'],
  ['quel port utilise le backend', 'runtime_status'],
  // --- environnement (environment_read) -------------------------------------
  ['etat de l environnement', 'environment_read'],
  ['montre les prerequis', 'environment_read'],
  ['quelles versions des sdk', 'environment_read'],
  ['show the environment status', 'environment_read'],
  ['check my sdk versions', 'environment_read'],
  ['environment status', 'environment_read'],
  // --- doctor : le VERBE decide ---------------------------------------------
  ['lance un diagnostic', 'doctor_run'],
  ['relance le doctor', 'doctor_run'],
  ['verifie la sante du systeme', 'doctor_run'],
  ['run the doctor', 'doctor_run'],
  ['run a diagnostic', 'doctor_run'],
  ['montre le dernier diagnostic', 'doctor_read'],
  ['affiche le diagnostic', 'doctor_read'],
  ['show the doctor report', 'doctor_read'],
  // --- analyse : lire vs relancer -------------------------------------------
  ['montre l analyse du projet', 'project_analysis_read'],
  ['affiche la derniere analyse', 'project_analysis_read'],
  ['show the project analysis', 'project_analysis_read'],
  ['relance l analyse du projet', 'project_analysis_run'],
  ['reanalyse le projet', 'project_analysis_run'],
  ['analyse le projet', 'project_analysis_run'],
  ['run the project analysis', 'project_analysis_run'],
  // --- CE QUI NE DOIT PAS ETRE CAPTURE --------------------------------------
  ['supprime le fichier logs.txt', null],
  ['supprime le dossier github', null],
  ['lis le fichier doctor.md', null],
  ['cree un fichier runtime.txt avec bonjour', null],
  ['fais un audit de securite', null],
  ['cherche les vulnerabilites', null],
  ['explique comment fonctionne le runtime', null],
  ['1+1 font combien', null],
  ['where is the logs configuration written', null],
  ['liste les fichiers', null],
];

for (const [phrase, attendu] of CASES) {
  const r = plat.parse(phrase);
  const obtenu = r ? r.tool : null;
  check('routage "' + phrase + '" -> ' + (attendu || 'aucun'),
    obtenu === attendu, 'obtenu=' + String(obtenu));
}

// Le verbe d'operation doit gagner sur le domaine dans les deux sens.
const a = plat.parse('montre l analyse du projet');
const b = plat.parse('relance l analyse du projet');
check('priorite du verbe : "montre" lit, "relance" lance',
  a && b && a.op === 'read' && b.op === 'run' && a.tool === 'project_analysis_read' && b.tool === 'project_analysis_run',
  'a=' + JSON.stringify(a && a.tool) + ' b=' + JSON.stringify(b && b.tool));

// Les 8 fonctions exigees par le prompt sont couvertes.
const offerts = new Set(CASES.map(([, o]) => o).filter(Boolean));
for (const t of ['project_analysis_read', 'doctor_run', 'devops_read', 'environment_read',
  'logs_read', 'license_status', 'extensions_list', 'runtime_status']) {
  check('fonction couverte : ' + t, offerts.has(t));
}

// Sans VERBE d'operation, la plateforme ne repond pas (une consigne longue qui
// parle de logs ou de runtime appartient au modele).
check('controle negatif : un domaine sans verbe ne declenche rien',
  plat.parse('regarde le docker compose du projet') === null &&
  plat.parse('journaux d erreurs') === null &&
  plat.parse('le moteur local repond') === null);
// Controle negatif : sans le verbe ni le domaine, le routeur ne repond rien.
check('controle negatif : une phrase neutre ne declenche pas la plateforme',
  plat.parse('bonjour') === null && plat.parse('ouvre le projet') === null);
// Controle negatif : un chemin disqualifie le routage, meme avec un domaine.
check('controle negatif : un chemin dans la phrase bloque la plateforme',
  plat.parse('montre le fichier docs/logs.md') === null);

console.log('P73 routage plateforme : ' + pass + ' checks passed, ' + fails.length + ' failed' +
  ' (' + CASES.length + ' phrases)');
for (const f of fails) console.log('  FAIL ' + f);
process.exit(fails.length ? 1 : 0);
