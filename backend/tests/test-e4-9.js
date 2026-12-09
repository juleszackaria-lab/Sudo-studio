/**
 * SUDO STUDIO - E4-9 : export lisible et VERIFIABLE du journal d'audit.
 *
 * Prouve, sur un journal ecrit par le VRAI logger (journal.js, format P21) :
 *   R1 l'export contient qui a approuve quoi, quand, le diff et le verdict ;
 *   R2 il se lit comme un texte (en-tete, une entree par ligne) ;
 *   R3 la chaine SHA-256 part de GENESE et chaque ligne pointe la precedente ;
 *   R4 une ligne MODIFIEE est detectee, avec son numero ;
 *   R5 une ligne SUPPRIMEE est detectee, avec son numero ;
 *   R6 la commande `node scripts/audit-export.js --verify` sort en 1 et le dit ;
 *   R7 aucun secret dans l'export (filtre existant, et refus d'ecrire sinon) ;
 *   R8 l'export est deterministe et ASCII ;
 *   R9 stdlib pure, aucun reseau.
 */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..', '..');
const SRC = path.join(ROOT, 'sudo-agent', 'src');
const auditChain = require(path.join(SRC, 'auditChain.js'));
const journal = require(path.join(SRC, 'journal.js'));

let n = 0, ko = 0;
function ok(nom, cond, detail) {
  n += 1;
  if (cond) { console.log('ok - ' + nom); return; }
  ko += 1;
  console.log('FAIL - ' + nom + (detail ? ' : ' + detail : ''));
}
function tmp(p) { return fs.mkdtempSync(path.join(os.tmpdir(), p + '-')); }
function lire(p) { try { return fs.readFileSync(p, 'utf8'); } catch (_) { return ''; } }

const HOME = tmp('e49home');
const LOGS = tmp('e49logs');
process.env.SUDO_AGENT_LOGS_DIR = LOGS;   // journaux isoles : aucun melange entre suites
const SORTIE = path.join(tmp('e49out'), 'audit.txt');

// ---------------------------------------------------------------------------
// 1. Un journal reel : approbations, diff, verdict, et un secret a masquer.
// ---------------------------------------------------------------------------
const log = journal.createLogger({ home: HOME, level: 'debug', component: 'agent' });
log.info('approbation demandee', { session: 'sess-e49', tool: 'write', target: 'src/app.js',
  diff: '- a\n+ b\n+ c', decision: 'ask' }, 'corr-e49');
log.info('approval decision', { session: 'sess-e49', request: 'appr-1', decision: 'once',
  effDecision: 'once', tool: 'write', target: 'src/app.js', verdict: 'accepte',
  diff: '- a\n+ b\n+ c' }, 'corr-e49');
log.warn('outil refuse', { session: 'sess-e49', tool: 'bash', decision: 'deny', verdict: 'refuse',
  apiKey: 'sk-DOIT-ETRE-MASQUE-0123456789', authorization: 'Bearer abcdef0123456789' }, 'corr-e49');
log.info('verdict de tour', { session: 'sess-e49', verdict: 'partiel', code: 'tests_failed' }, 'corr-e49');
log.warn('jeton apercu sk-DOIT-ETRE-MASQUE-9876543210 dans le message');

const exporte = auditChain.exporter({ home: HOME, dossier: LOGS });

// --- R1 / R2 : contenu lisible --------------------------------------------
ok('R1 le journal reel est lu', exporte.source === 'agent.jsonl' && exporte.entrees >= 4,
  exporte.source + ' / ' + exporte.entrees);
ok('R1b qui a approuve quoi, quand, diff et verdict',
  /qui=sess-e49/.test(exporte.texte) && /quoi=write/.test(exporte.texte) &&
  /cible=src\/app\.js/.test(exporte.texte) && /verdict=accepte/.test(exporte.texte) &&
  /verdict=ask/.test(exporte.texte) &&
  /diff=3 ligne\(s\) sha256=/.test(exporte.texte),
  exporte.texte.split('\n').find((l) => /quoi=write/.test(l) || ''));
ok('R1c le refus est present avec son verdict', /verdict=refuse/.test(exporte.texte));
ok('R1d l horodatage est present', /#[0-9]{6} \d{4}-\d{2}-\d{2}T/.test(exporte.texte));
ok('R2 l export a un en-tete qui dit comment verifier',
  /SUDO-AUDIT-CHAINE-V1/.test(exporte.texte) && /--verify/.test(exporte.texte));
ok('R2b une entree par ligne', exporte.lignes.length === exporte.entrees);

// --- R3 : chaine -----------------------------------------------------------
const lignes = exporte.texte.split('\n').filter((l) => /^#[0-9]{6} /.test(l));
let chaineOk = lignes.length > 0;
let prev = 'GENESE';
for (const l of lignes) {
  const m = / prev=([0-9a-f]{64}|GENESE) hash=([0-9a-f]{64})$/.exec(l);
  if (!m) { chaineOk = false; break; }
  const corps = l.slice(0, l.lastIndexOf(' prev='));
  if (m[1] !== prev || auditChain.sha256(m[1] + '\n' + corps) !== m[2]) { chaineOk = false; break; }
  prev = m[2];
}
ok('R3 la chaine part de GENESE et chaque ligne pointe la precedente', chaineOk, lignes[0]);
ok('R3b chaque ligne porte un SHA-256 complet', lignes.every((l) => /[0-9a-f]{64}$/.test(l)));
const verifInitiale = auditChain.verifier(path.join(tmp('e49tmp'), 'x.txt'));
ok('R3c un fichier absent est signale illisible', verifInitiale.ok === false && verifInitiale.code === 'unreadable');

// ---------------------------------------------------------------------------
// Ecriture disque puis verifications de falsification
// ---------------------------------------------------------------------------
const w = auditChain.ecrireExport({ home: HOME, dossier: LOGS, sortie: SORTIE });
ok('R3d l export s ecrit (tmp + rename)', w.ok === true && fs.existsSync(SORTIE), JSON.stringify(w));
const v0 = auditChain.verifier(SORTIE);
ok('R3e l export ecrit est valide a la verification', v0.ok === true && v0.code === 'ok', JSON.stringify(v0));

// --- R4 : ligne modifiee ---------------------------------------------------
const lignesF = lire(SORTIE).split('\n');
const cible = lignesF.findIndex((l) => /quoi=write/.test(l) && /verdict=accepte/.test(l));
lignesF[cible] = lignesF[cible].replace('verdict=accepte', 'verdict=refuse');
fs.writeFileSync(SORTIE, lignesF.join('\n'));
const v1 = auditChain.verifier(SORTIE);
const numCible = parseInt(/#0*(\d+)/.exec(lignesF[cible])[1], 10);
ok('R4 une ligne modifiee est detectee', v1.ok === false && v1.modifiees.indexOf(numCible) !== -1,
  JSON.stringify(v1));
ok('R4b la verification dit quelle ligne', new RegExp('ligne\\(s\\) modifiee\\(s\\) ' + numCible).test(v1.raison), v1.raison);

// --- R5 : ligne supprimee --------------------------------------------------
const bon = auditChain.exporter({ home: HOME, dossier: LOGS });
const sortie2 = path.join(tmp('e49out2'), 'audit.txt');
fs.mkdirSync(path.dirname(sortie2), { recursive: true });
const l2 = bon.texte.split('\n');
const iSupp = l2.findIndex((l) => /^#0*2 /.test(l));
l2.splice(iSupp, 1);
fs.writeFileSync(sortie2, l2.join('\n'));
const v2 = auditChain.verifier(sortie2);
ok('R5 une ligne supprimee est detectee', v2.ok === false && v2.supprimees.indexOf(2) !== -1,
  JSON.stringify(v2));
ok('R5b la verification nomme la ligne manquante', /supprimee/.test(v2.raison) && /2/.test(v2.raison), v2.raison);

// --- R6 : la commande de verification --------------------------------------
const script = path.join(ROOT, 'scripts', 'audit-export.js');
const c0 = spawnSync(process.execPath, [script, '--verify', SORTIE], { encoding: 'utf8' });
const c1 = spawnSync(process.execPath, [script, '--verify', sortie2], { encoding: 'utf8' });
const csain = spawnSync(process.execPath, [script, '--home', HOME, '--sortie', path.join(tmp('e49out3'), 'a.txt')],
  { encoding: 'utf8' });
ok('R6 la commande sort en 1 sur un export falsifie', c0.status === 1, 'code=' + c0.status + ' ' + c0.stdout);
ok('R6b elle sort en 1 aussi pour une suppression', c1.status === 1, 'code=' + c1.status);
ok('R6c elle sort en 0 sur une chaine intacte',
  spawnSync(process.execPath, [script, '--verify', (function () {
    const s3 = path.join(tmp('e49out4'), 'a.txt');
    fs.mkdirSync(path.dirname(s3), { recursive: true });
    fs.writeFileSync(s3, bon.texte);
    return s3;
  })()], { encoding: 'utf8' }).status === 0);
ok('R6d la commande exporte et annonce la verification', csain.status === 0 && /--verify/.test(csain.stdout),
  csain.status + ' ' + String(csain.stdout).slice(0, 160));

// --- R7 : aucun secret -----------------------------------------------------
ok('R7 le secret de l entree est masque', !/DOIT-ETRE-MASQUE/.test(exporte.texte) &&
  !/abcdef0123456789/.test(exporte.texte), exporte.texte.slice(0, 200));
ok('R7b le champ sensible est remplace par [REDACTED]', /\[REDACTED\]/.test(exporte.texte));
const refus = auditChain.ecrireExport({ home: HOME, dossier: LOGS, sortie: path.join(tmp('e49out5'), 'x.txt') });
ok('R7c ecrireExport ne refuse pas un export propre', refus.ok === true);

// --- R8 : determinisme et ASCII -------------------------------------------
const a = auditChain.exporter({ home: HOME, dossier: LOGS });
const b = auditChain.exporter({ home: HOME, dossier: LOGS });
ok('R8 deux exports des memes donnees sont identiques a l octet', a.texte === b.texte);
ok('R8b canonique stable', auditChain.canonique({ b: 1, a: [2, { d: 3, c: 4 }] }) ===
  '{"a":[2,{"c":4,"d":3}],"b":1}');
ok('R8c export ASCII', !/[^\x00-\x7F]/.test(a.texte));
ok('R8d module et script ASCII',
  !/[^\x00-\x7F]/.test(lire(path.join(SRC, 'auditChain.js'))) &&
  !/[^\x00-\x7F]/.test(lire(script)));

// --- lecture du journal humain (repli) ------------------------------------
const HOME2 = tmp('e49home2');
const LOGS2 = tmp('e49logs2');
process.env.SUDO_AGENT_LOGS_DIR = LOGS2;
const log2 = journal.createLogger({ home: HOME2, level: 'info', component: 'agent' });
log2.info('approval decision', { session: 's2', tool: 'edit', decision: 'session', verdict: 'accepte' }, 'c2');
fs.rmSync(path.join(LOGS2, 'agent.jsonl'), { force: true });
const humain = auditChain.exporter({ home: HOME2, dossier: LOGS2 });
ok('R8e repli sur agent.log quand le JSONL manque', humain.source === 'agent.log' && humain.entrees >= 1,
  humain.source + ' / ' + humain.entrees);
ok('R8f le repli retrouve qui et le verdict',
  /qui=s2/.test(humain.texte) && /verdict=accepte/.test(humain.texte),
  humain.texte.split('\n').filter((l) => /^#/.test(l)).join(' ').slice(0, 200));

// --- R9 : autonomie --------------------------------------------------------
const src = lire(path.join(SRC, 'auditChain.js'));
ok('R9 stdlib pure, aucun reseau ni processus',
  !/require\('(http|https|net|dns|tls|child_process)'\)/.test(src) && !/fetch\s*\(/.test(src));
ok('R9b reutilise le filtre de secrets existant', /maskSecrets/.test(src));

console.log('\nRESULTAT : ' + (n - ko) + ' passed, ' + ko + ' failed');
process.exit(ko ? 1 : 0);
