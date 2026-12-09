/**
 * SUDO STUDIO - E4-5 : quotas de session.
 *
 * Prouve, sans reseau et sans modele :
 *   R1 les quotas viennent d'un fichier de donnees (defaut + surcharge admin) ;
 *   R2 une valeur invalide retombe sur le defaut ET l'ecart est annonce ;
 *   R3 boucle infinie : la commande est bornee, tuee, et le motif est nomme ;
 *   R4 duree de session depassee : refus avant execution, motif nomme ;
 *   R5 ecriture massive : refus AVANT d'ecrire, rien sur le disque ;
 *   R6 bombe de processus : le 3e processus est refuse et l'arbre est tue ;
 *   R7 apres arret, plus aucun outil ne s'execute ;
 *   R8 l'etat porte motif + valeur atteinte + limite (jamais un "arrete" muet) ;
 *   R9 module stdlib, ASCII, sans reseau ; fichier de donnees coherent ;
 *   R10 le tour d'agent termine en ANNULE quand le quota est depasse.
 */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.resolve(__dirname, '..', '..');
const SRC = path.join(ROOT, 'sudo-agent', 'src');
const quotas = require(path.join(SRC, 'quotas.js'));
const tools = require(path.join(SRC, 'tools.js'));
const exec = require(path.join(SRC, 'exec.js'));

let n = 0, ko = 0;
function ok(nom, cond, detail) {
  n += 1;
  if (cond) { console.log('ok - ' + nom); return; }
  ko += 1;
  console.log('FAIL - ' + nom + (detail ? ' : ' + detail : ''));
}
function tmp(nom) { return fs.mkdtempSync(path.join(os.tmpdir(), nom)); }
function ctxDe(d) {
  return { root: d, mode: 'build', run: { killFns: [], calls: [] }, sessionKill: [], lang: 'fr' };
}
function valeurs(v) {
  return Object.assign({ duree_max_commande_ms: 20000, duree_max_session_ms: 60000,
    octets_ecrits_session: 1000000, processus_enfants: 4 }, v);
}

// --- R1 : fichier de donnees ----------------------------------------------
const cDef = quotas.charger();
ok('R1 le fichier par defaut est lu', cDef.existe === true && /quotas\.json$/.test(cDef.source),
  cDef.source);
ok('R1b les quatre quotas sont presents', quotas.CLES.every((k) => typeof cDef.quotas[k] === 'number' && cDef.quotas[k] > 0),
  JSON.stringify(cDef.quotas));
const fAdmin = path.join(tmp('e4-5-cfg-'), 'quotas.json');
fs.writeFileSync(fAdmin, JSON.stringify({ duree_max_commande_ms: 4321, processus_enfants: 2 }));
const cAdm = quotas.charger({ fichier: fAdmin });
ok ('R1c la surcharge administrateur est prise en compte',
  cAdm.quotas.duree_max_commande_ms === 4321 && cAdm.quotas.processus_enfants === 2);
ok('R1d les cles absentes gardent le defaut',
  cAdm.quotas.duree_max_session_ms === quotas.DEFAUTS.duree_max_session_ms);
process.env.SUDO_AGENT_QUOTAS_FILE = fAdmin;
ok('R1e la variable d environnement pointe le fichier',
  quotas.charger().quotas.duree_max_commande_ms === 4321);
delete process.env.SUDO_AGENT_QUOTAS_FILE;

// --- R2 : valeur invalide = defaut + avertissement ------------------------
const fBad = path.join(tmp('e4-5-bad-'), 'quotas.json');
fs.writeFileSync(fBad, JSON.stringify({ duree_max_commande_ms: -5, octets_ecrits_session: 'beaucoup', inconnu: 1 }));
const cBad = quotas.charger({ fichier: fBad });
ok('R2 une valeur invalide ne casse pas la session',
  cBad.ok === true && cBad.quotas.duree_max_commande_ms === quotas.DEFAUTS.duree_max_commande_ms &&
  cBad.quotas.octets_ecrits_session === quotas.DEFAUTS.octets_ecrits_session, JSON.stringify(cBad.quotas));
ok('R2b l ecart est annonce (2 valeurs + 1 cle inconnue)', cBad.avertissements.length === 3,
  JSON.stringify(cBad.avertissements));
const cAbsent = quotas.charger({ fichier: path.join(os.tmpdir(), 'e4-5-absent-' + Date.now() + '.json') });
ok('R2c fichier absent : defauts appliques ET annonces',
  cAbsent.existe === false && /aucun fichier/.test(cAbsent.avertissements[0]));

// --- R3 : boucle infinie ---------------------------------------------------
(async () => {
  const d3 = tmp('e4-5-boucle-');
  quotas.ouvrir({ root: d3, valeurs: valeurs({ duree_max_commande_ms: 400 }) });
  const ctx = ctxDe(d3);
  const t0 = Date.now();
  const r = await tools.executeTool(ctx, 'bash', { command: 'while true; do :; done' }, { preApproved: true });
  const duree = Date.now() - t0;
  ok('R3 une boucle infinie est arretee', r.status === 'error' && r.code === 'quota',
    JSON.stringify(r).slice(0, 200));
  ok('R3b elle ne depasse pas le quota de commande (400 ms) + marge', duree < 5000, 'duree=' + duree + ' ms');
  ok('R3c le motif est nomme', quotas.etat().motif === 'duree_max_commande' &&
    /duree_max_commande/.test(r.reason || ''), quotas.etat().motif);
  ok('R3d la valeur atteinte et la limite sont donnees',
    quotas.etat().valeurAtteinte > 400 && quotas.etat().limite === 400,
    JSON.stringify([quotas.etat().valeurAtteinte, quotas.etat().limite]));

  // --- R7 : plus rien ne s'execute apres l'arret --------------------------
  const r7 = await tools.executeTool(ctxDe(tmp('e4-5-apres-')), 'bash', { command: 'echo encore' }, { preApproved: true });
  ok('R7 apres arret, plus aucun outil ne s execute', r7.status === 'error' && r7.code === 'quota');

  // --- R4 : duree de session ----------------------------------------------
  const d4 = tmp('e4-5-session-');
  quotas.ouvrir({ root: d4, valeurs: valeurs({ duree_max_commande_ms: 3000, duree_max_session_ms: 300 }) });
  await new Promise((res) => setTimeout(res, 450));
  const r4 = await tools.executeTool(ctxDe(d4), 'bash', { command: 'echo trop tard' }, { preApproved: true });
  ok('R4 la duree de session est verifiee avant execution',
    r4.status === 'error' && r4.code === 'quota' && quotas.etat().motif === 'duree_max_session',
    JSON.stringify([r4.code, quotas.etat().motif]));

  // --- R5 : ecriture massive ----------------------------------------------
  const d5 = tmp('e4-5-ecriture-');
  quotas.ouvrir({ root: d5, valeurs: valeurs({ octets_ecrits_session: 1000 }) });
  const r5 = await tools.executeTool(ctxDe(d5), 'write', { file: 'gros.txt', content: 'x'.repeat(5000) }, { preApproved: true });
  ok('R5 une ecriture au-dela du quota est refusee avant d ecrire',
    r5.status === 'error' && r5.code === 'quota' && !fs.existsSync(path.join(d5, 'gros.txt')),
    JSON.stringify(r5).slice(0, 200));
  ok('R5b le motif est octets_ecrits_session', quotas.etat().motif === 'octets_ecrits_session' &&
    quotas.etat().valeurAtteinte === 5000 && quotas.etat().limite === 1000,
    JSON.stringify([quotas.etat().motif, quotas.etat().valeurAtteinte, quotas.etat().limite]));

  // --- R6 : bombe de processus --------------------------------------------
  const d6 = tmp('e4-5-procs-');
  quotas.ouvrir({ root: d6, valeurs: valeurs({ processus_enfants: 1 }) });
  const ctx6 = ctxDe(d6);
  const a = await tools.executeTool(ctx6, 'exec_start', { command: 'sleep 5' }, { preApproved: true });
  const b = await tools.executeTool(ctx6, 'exec_start', { command: 'sleep 5' }, { preApproved: true });
  ok('R6 le processus au-dela du quota est refuse',
    a.status === 'done' && b.status === 'error' && b.code === 'quota', JSON.stringify([a.status, b.status, b.code]));
  ok('R6b le motif est processus_enfants', quotas.etat().motif === 'processus_enfants' &&
    quotas.etat().valeurAtteinte === 2 && quotas.etat().limite === 1,
    JSON.stringify([quotas.etat().motif, quotas.etat().valeurAtteinte, quotas.etat().limite]));
  await new Promise((res) => setTimeout(res, 700));
  const procs = exec.listProcs();
  ok('R6c l arbre est tue a l arret', procs.every((p) => p.running === false),
    JSON.stringify(procs.map((p) => p.running)));
  try { exec.stopAll(); } catch (_) {}

  // --- R8 : etat lisible ---------------------------------------------------
  const e = quotas.etat();
  ok('R8 l etat porte statut/motif/valeur/limite',
    e.active === true && e.statut === 'aborted' && !!e.motif &&
    e.valeurAtteinte !== null && e.limite !== null && typeof e.at === 'string', JSON.stringify(e).slice(0, 200));
  ok('R8b le message nomme le motif et les deux valeurs',
    /processus_enfants/.test(quotas.messageArret(e)) && /valeur atteinte 2/.test(quotas.messageArret(e)) &&
    /limite 1/.test(quotas.messageArret(e)), quotas.messageArret(e));
  quotas.fermer();
  ok('R8c sans session, aucun quota ne s applique', quotas.etat().active === false &&
    quotas.verifier().ok === true);

  // --- R9 : module et fichier de donnees ----------------------------------
  const src = fs.readFileSync(path.join(SRC, 'quotas.js'), 'utf8');
  ok('R9 stdlib pure, sans reseau', !/require\('(http|https|net|dns|tls|child_process)'\)/.test(src) &&
    !/fetch\s*\(/.test(src));
  ok('R9b ASCII', !/[^\x00-\x7F]/.test(src));
  const data = JSON.parse(fs.readFileSync(path.join(ROOT, 'sudo-agent', 'data', 'quotas.json'), 'utf8'));
  ok('R9c le fichier livre contient les quatre quotas',
    quotas.CLES.every((k) => typeof data[k] === 'number'));
  ok('R9d aucun npx / installation', !/npx|npm install/.test(src));

  // --- R10 : le tour se termine en ANNULE ---------------------------------
  const loopSrc = fs.readFileSync(path.join(SRC, 'loop.js'), 'utf8');
  ok('R10 le tour lit les quotas et rend ANNULE',
    /quotas\.ouvrir\(/.test(loopSrc) && /qa\.statut === 'aborted'/.test(loopSrc) &&
    /runStatus = 'ANNULE'/.test(loopSrc) && /code === 'quota'/.test(loopSrc));
  ok('R10b aucun demarrage silencieux : les avertissements de quotas sont journalises',
    /quotas de session/.test(loopSrc));

  console.log('\nRESULTAT : ' + (n - ko) + ' passed, ' + ko + ' failed');
  process.exit(ko ? 1 : 0);
})();
