/**
 * SUDO STUDIO - E4-4 : transaction tout-ou-rien par etape.
 *
 * Ce que la suite prouve :
 *   R1 l'instantane et son registre sur disque existent avant la 1re ecriture ;
 *   R2 echec au 3e fichier sur 4 : les 2 premiers reviennent a l'octet pres,
 *      le 3e est inchange, le 4e n'existe pas, rien n'est annonce comme ecrit ;
 *   R3 un fichier CREE pendant le pas est supprime par la restauration ;
 *   R4 reprise apres plantage : une transaction laissee ouverte est restauree
 *      au demarrage suivant (registre illisible ou non) ;
 *   R5 chemin hors projet : transaction refusee, rien n'est ecrit ;
 *   R6 approbation requise au milieu de la liste = pas annule, pas a moitie ;
 *   R7 les octets sont rendus tels quels (CRLF compris) ;
 *   R8 le bilan de guidedTurn annonce le pas annule et la restauration ;
 *   R9 chantier : restaure une transaction ouverte avant de continuer ;
 *   R10 API reutilisable (debut/valider/restaurer/reprendre) exportee ;
 *   R11 module stdlib pure, sans reseau, ASCII.
 */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.resolve(__dirname, '..', '..');
const SRC = path.join(ROOT, 'sudo-agent', 'src');
const txMod = require(path.join(SRC, 'transaction.js'));
const edit = require(path.join(SRC, 'editReliable.js'));

let n = 0, ko = 0;
function ok(nom, cond, detail) {
  n += 1;
  if (cond) { console.log('ok - ' + nom); return; }
  ko += 1;
  console.log('FAIL - ' + nom + (detail ? ' : ' + detail : ''));
}
function tmp(nom) { return fs.mkdtempSync(path.join(os.tmpdir(), nom)); }
function sha(p) {
  try { return crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex'); }
  catch (_) { return 'ABSENT'; }
}
function projet() {
  const d = tmp('e4-4-');
  fs.mkdirSync(path.join(d, 'src'), { recursive: true });
  fs.writeFileSync(path.join(d, 'src', 'a.js'), 'const a = 1;\n');
  fs.writeFileSync(path.join(d, 'src', 'b.js'), 'const b = 1;\r\nconst b2 = 2;\r\n'); // CRLF volontaire
  return d;
}

// --- R11 : module autonome -------------------------------------------------
const srcTx = fs.readFileSync(path.join(SRC, 'transaction.js'), 'utf8');
ok('R11 stdlib pure, aucun reseau',
  !/require\('(http|https|net|dns|tls|child_process)'\)/.test(srcTx) && !/fetch\s*\(/.test(srcTx) &&
  /require\('crypto'\)/.test(srcTx));
ok('R11b ASCII', !/[^\x00-\x7F]/.test(srcTx));

// --- R1 : instantane + registre -------------------------------------------
const d1 = projet();
const avantA = sha(path.join(d1, 'src', 'a.js'));
const tx1 = txMod.debut(d1, ['src/a.js', 'src/b.js']);
const reg = path.join(d1, txMod.DIR_REGISTRE, tx1.id + '.json');
ok('R1 le registre est ecrit avant toute ecriture', fs.existsSync(reg));
ok('R1b l instantane contient le contenu d avant',
  tx1.fichiers.length === 2 && tx1.fichiers[0].avantTexte === 'const a = 1;\n' &&
  tx1.fichiers[0].avantHash === crypto.createHash('sha256').update('const a = 1;\n').digest('hex'),
  JSON.stringify(tx1.fichiers.map((f) => f.chemin)));
txMod.valider(tx1);
ok('R1c valider efface le registre et laisse les fichiers', !fs.existsSync(reg) &&
  sha(path.join(d1, 'src', 'a.js')) === avantA);

// --- R2 : echec au 3e fichier sur 4 ---------------------------------------
const d2 = projet();
const h2 = ['src/a.js', 'src/b.js'].map((f) => sha(path.join(d2, f)));
const r2 = edit.appliquerBlocs([
  { type: 'fichier', chemin: 'src/a.js', contenu: 'const a = 99;\n' },
  { type: 'edition', chemin: 'src/b.js', ancien: 'const b2 = 2;', nouveau: 'const b2 = 3;' },
  { type: 'fichier', chemin: 'src/c.js', contenu: 'function c( {\n' },   // syntaxe refusee
  { type: 'fichier', chemin: 'src/d.js', contenu: 'const d = 4;\n' },
], { root: d2 });
ok('R2 le pas est annule et rien n est compte comme ecrit', r2.ecrits === 0 && r2.bloquant === true,
  'ecrits=' + r2.ecrits);
ok('R2b le 1er fichier revient a l octet pres', sha(path.join(d2, 'src', 'a.js')) === h2[0]);
ok('R2c le 2e fichier (CRLF) revient a l octet pres', sha(path.join(d2, 'src', 'b.js')) === h2[1]);
ok('R2d le 3e fichier refuse n existe pas', !fs.existsSync(path.join(d2, 'src', 'c.js')));
ok('R2e le 4e fichier n a jamais ete ecrit', !fs.existsSync(path.join(d2, 'src', 'd.js')));
ok('R2f la transaction annonce une restauration verifiee par hash',
  r2.tx && r2.tx.etat === 'restauree' && /hash/.test(r2.tx.detail), JSON.stringify(r2.tx));
ok('R2g chaque resultat porte la mention annule + restauration',
  r2.resultats.every((x) => x.annule === true && /verifiee par hash/.test(String(x.restauration))),
  JSON.stringify(r2.resultats.map((x) => [x.chemin, x.annule, x.restauration])));
ok('R2h le registre ne reste pas ouvert', txMod.lister(d2).length === 0);

// --- R3 : un fichier cree est supprime ------------------------------------
const d3 = projet();
const r3 = edit.appliquerBlocs([
  { type: 'fichier', chemin: 'src/neuf.js', contenu: 'const n = 1;\n' },
  { type: 'edition', chemin: 'src/absent.js', ancien: 'x', nouveau: 'y' },  // introuvable
], { root: d3 });
ok('R3 un fichier cree pendant le pas est supprime', r3.ecrits === 0 &&
  !fs.existsSync(path.join(d3, 'src', 'neuf.js')), 'ecrits=' + r3.ecrits);

// --- R4 : reprise apres plantage ------------------------------------------
const d4 = projet();
const h4 = sha(path.join(d4, 'src', 'a.js'));
const tx4 = txMod.debut(d4, ['src/a.js', 'src/grand.js']);
// on simule le plantage : ecritures faites, aucune validation, processus mort
fs.writeFileSync(path.join(d4, 'src', 'a.js'), 'const a = "ecrit puis plante";\n');
fs.writeFileSync(path.join(d4, 'src', 'grand.js'), 'const g = 1;\n');
ok('R4 une transaction ouverte est visible', txMod.lister(d4).length === 1);
const rep = txMod.reprendre(d4);
ok('R4b la reprise restaure et le dit', rep.reprises === 1 && rep.ok === true,
  JSON.stringify(rep));
ok('R4c le fichier modifie est revenu a son octet pres', sha(path.join(d4, 'src', 'a.js')) === h4);
ok('R4d le fichier cree par le pas interrompu est supprime',
  !fs.existsSync(path.join(d4, 'src', 'grand.js')));
ok('R4e le registre est nettoye', txMod.lister(d4).length === 0);
ok('R4f sans transaction ouverte, la reprise ne fait rien',
  txMod.reprendre(d4).reprises === 0);

// --- R5 : hors racine ------------------------------------------------------
const d5 = projet();
const refus = edit.appliquerBlocs([{ type: 'fichier', chemin: '../evade.js', contenu: 'x' }], { root: d5 });
ok('R5 un chemin hors projet est refuse sans rien ecrire',
  refus.ecrits === 0 && refus.bloquant === true && !fs.existsSync(path.join(d5, '..', 'evade.js')),
  JSON.stringify(refus).slice(0, 160));

// --- R6 : approbation requise au milieu -----------------------------------
const d6 = projet();
fs.writeFileSync(path.join(d6, 'src', 'long.js'), 'ligne 1\nligne 2\nligne 3\n');
const h6 = sha(path.join(d6, 'src', 'long.js'));
const avantA6 = sha(path.join(d6, 'src', 'a.js'));
const r6 = edit.appliquerBlocs([
  { type: 'fichier', chemin: 'src/a.js', contenu: 'const a = 42;\n' },
  // ancien qui n existe pas mot pour mot mais s en approche -> approbation requise
  { type: 'edition', chemin: 'src/long.js', ancien: 'ligne 1\nligne 2 \nligne 3', nouveau: 'x' },
], { root: d6, approve: false });
ok('R6 approbation requise = pas annule', r6.ecrits === 0 && r6.bloquant === true &&
  r6.resultats.some((x) => x.statut === 'approbation_requise'), JSON.stringify(r6.resultats.map((x) => x.statut)));
ok('R6b l ecriture deja faite est annulee',
  fs.readFileSync(path.join(d6, 'src', 'a.js'), 'utf8') === 'const a = 1;\n' &&
  sha(path.join(d6, 'src', 'a.js')) === avantA6, 'a.js=' + JSON.stringify(fs.readFileSync(path.join(d6, 'src', 'a.js'), 'utf8')));
ok('R6c le fichier long est inchange', sha(path.join(d6, 'src', 'long.js')) === h6);

// --- R7 : octets rendus tels quels (CRLF) ---------------------------------
const d7 = projet();
const b7 = fs.readFileSync(path.join(d7, 'src', 'b.js'));   // contient des \r\n
edit.appliquerBlocs([
  { type: 'fichier', chemin: 'src/b.js', contenu: 'const b = 0;\n' },
  { type: 'fichier', chemin: 'src/x.js', contenu: 'const x = ;\n' },
], { root: d7 });
ok('R7 les octets d origine sont rendus tels quels (CRLF)',
  Buffer.compare(fs.readFileSync(path.join(d7, 'src', 'b.js')), b7) === 0);

// --- R8 : le bilan guidedTurn ---------------------------------------------
const guidedTurn = require(path.join(SRC, 'guidedTurn.js'));
(async () => {
  const d8 = projet();
  const chat = async () => ({ text: 'BLOC FICHIER: src/a.js\nconst a = 7;\nFIN BLOC\n' +
    'BLOC FICHIER: src/z.js\nfunction z( {\nFIN BLOC\n' });
  const tour = await guidedTurn.guidedTurn({
    root: d8, task: 'modifie a et ajoute z', chat: chat, verifier: false, profilId: 'petit',
  });
  ok('R8 le bilan n annonce aucun fichier ecrit', /Aucun fichier ecrit/.test(tour.bilan.texte),
    tour.bilan.texte.slice(0, 160));
  ok('R8b le bilan dit que le pas a ete annule et restaure',
    /PAS ANNULE/.test(tour.bilan.texte) && /verifiee par hash/.test(tour.bilan.texte),
    tour.bilan.texte.slice(0, 240));
  ok('R8c le fichier a est revenu a son contenu d origine',
    fs.readFileSync(path.join(d8, 'src', 'a.js'), 'utf8') === 'const a = 1;\n');
  ok('R8d le bilan reste non_fait', tour.bilan.verdict === 'non_fait', tour.bilan.verdict);

  // --- R9 : chantier restaure une transaction ouverte avant de continuer ---
  const chantier = require(path.join(SRC, 'chantier.js'));
  const d9 = projet();
  const h9 = sha(path.join(d9, 'src', 'a.js'));
  const tx9 = txMod.debut(d9, ['src/a.js']);
  fs.writeFileSync(path.join(d9, 'src', 'a.js'), 'const a = "plante";\n');
  await chantier.executer({
    root: d9, cahier: 'ajoute une page de contact', chat: async () => ({ text: '' }),
    onEvent: () => {},
  });
  ok('R9 chantier restaure la transaction ouverte avant de continuer',
    sha(path.join(d9, 'src', 'a.js')) === h9 && txMod.lister(d9).length === 0,
    'lister=' + txMod.lister(d9).length);

  // --- R10 : API reutilisable (E4-B) --------------------------------------
  ok('R10 API exportee', ['debut', 'valider', 'restaurer', 'reprendre', 'lister', 'hacher']
    .every((k) => typeof txMod[k] === 'function'));
  ok('R10b hacher distingue absent et vide', txMod.hacher(null) === 'ABSENT' &&
    txMod.hacher('') !== 'ABSENT');
  ok('R10c editReliable expose la transaction',
    edit.transaction && typeof edit.transaction.debut === 'function');

  console.log('\nRESULTAT : ' + (n - ko) + ' passed, ' + ko + ' failed');
  process.exit(ko ? 1 : 0);
})();
