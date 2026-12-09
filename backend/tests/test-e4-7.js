/**
 * SUDO STUDIO - E4-7 : index de symboles et renommage dans tout le projet.
 *
 * Prouve, sans modele, sans embedding et sans reseau :
 *   R1 l'index couvre TOUT le projet (exports, fonctions, classes, routes) et
 *      pas seulement les fichiers deja faits ;
 *   R2 il est borne et le DIT quand il est tronque ;
 *   R3 il est rafraichissable a la demande ;
 *   R4 les signatures utiles sont injectees dans les fiches (meme dossier
 *      d'abord, symboles cites ensuite), de facon deterministe ;
 *   R5 l'apercu du renommage liste fichiers, occurrences et declarations sans
 *      rien ecrire ;
 *   R6 les refus sont deterministes : symbole absent, collision, nom invalide ;
 *   R7 le renommage ecrit via la transaction E4-4 (tout-ou-rien verifie par
 *      hash) et ne touche pas aux mots qui contiennent le nom ;
 *   R8 un echec en cours d'ecriture restaure TOUT le projet a l'octet pres ;
 *   R9 l'outil rename_symbol passe par l'approbation (chemin normal) ;
 *   R10 la capacite est declaree FR+EN, visible dans la liste generee ;
 *   R11 stdlib pure, ASCII, aucun reseau.
 */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.resolve(__dirname, '..', '..');
const SRC = path.join(ROOT, 'sudo-agent', 'src');
const si = require(path.join(SRC, 'symbolIndex.js'));
const tools = require(path.join(SRC, 'tools.js'));
const cap2 = require(path.join(SRC, 'capabilities2.js'));
const registry = require(path.join(SRC, 'capabilityRegistry.js'));
const chantier = require(path.join(SRC, 'chantier.js'));

let n = 0, ko = 0;
function ok(nom, cond, detail) {
  n += 1;
  if (cond) { console.log('ok - ' + nom); return; }
  ko += 1;
  console.log('FAIL - ' + nom + (detail ? ' : ' + detail : ''));
}
function tmp(nom) { return fs.mkdtempSync(path.join(os.tmpdir(), nom)); }
function sha(p) { try { return crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex'); } catch (_) { return 'ABSENT'; } }
function projet() {
  const d = tmp('e4-7-');
  fs.mkdirSync(path.join(d, 'src'), { recursive: true });
  fs.writeFileSync(path.join(d, 'src', 'calcul.js'),
    'function calcTotal(a, b) { return a + b; }\n' +
    'class CalcEngine { run() {} }\n' +
    'module.exports = { calcTotal, CalcEngine };\n');
  fs.writeFileSync(path.join(d, 'src', 'app.js'),
    'const calcTotal = require("./calcul");\n' +
    'const totalCalcTotal = calcTotal(1, 2);\n' +
    'app.get("/total", (q, r) => r.send(String(totalCalcTotal)));\n');
  fs.writeFileSync(path.join(d, 'src', 'api.py'), 'def calcTotal(x):\n    return x\n');
  return d;
}

// --- R1 : index du projet --------------------------------------------------
const d1 = projet();
const idx = si.construire(d1);
const noms = idx.symboles.map((s) => s.nom);
ok('R1 l index trouve les fonctions JS et Python', noms.indexOf('calcTotal') !== -1);
ok('R1b l index trouve les classes', noms.indexOf('CalcEngine') !== -1);
ok('R1c l index trouve les routes', noms.some((x) => /^GET \/total$/.test(x)), noms.join(','));
ok('R1d l index couvre un fichier jamais "fait" par le chantier',
  idx.symboles.some((s) => s.fichier === 'src/api.py'), 'fichiers=' + idx.fichiers);
ok('R1e les homonymes sont gardes (multi-fichiers)',
  si.chercher(idx, 'calcTotal').length >= 3,
  JSON.stringify(si.chercher(idx, 'calcTotal').map((s) => s.fichier)));
ok('R1f generosite : export + fonction dans le meme fichier restent distincts',
  si.chercher(idx, 'calcTotal').filter((s) => s.fichier === 'src/calcul.js').length >= 2);

// --- R2 : bornes -----------------------------------------------------------
const d2 = tmp('e4-7-borne-');
fs.mkdirSync(path.join(d2, 'src'), { recursive: true });
let gros = '';
for (let i = 0; i < 200; i++) gros += 'function f' + i + '() {}\n';
fs.writeFileSync(path.join(d2, 'src', 'x.js'), gros);
const idx2 = si.construire(d2, { maxSymboles: 5 });
ok('R2 un index borne s annonce tronque', idx2.tronque === true && idx2.symboles.length === 5,
  'symboles=' + idx2.symboles.length + ' tronque=' + idx2.tronque);
ok('R2c le nombre de fichiers est lui aussi borne', si.construire(d2, { max: 0 }).fichiers <= 3000);
ok('R2b un index complet ne se dit PAS tronque', idx.tronque === false);

// --- R3 : rafraichissement -------------------------------------------------
fs.writeFileSync(path.join(d1, 'src', 'nouveau.js'), 'function fonctionNeuve() {}\n');
const raf = si.rafraichir(d1);
ok('R3 le rafraichissement voit le fichier ajoute',
  raf.ok === true && si.chercher(raf.index, 'fonctionNeuve').length === 1,
  'symboles=' + raf.symboles);

// --- R4 : signatures utiles dans les fiches -------------------------------
const sig = si.signaturesUtiles(idx, { chemin: 'src/app2.js', exigences: 'utilise calcTotal' });
ok('R4 les signatures utiles citent les fichiers du projet', sig.length > 0 && sig.length <= 6,
  JSON.stringify(sig));
ok('R4b les symboles cites dans les exigences sont prioritaires (marques *)',
  sig.some((l) => l.charAt(0) === '*' && /calcTotal/.test(l)), JSON.stringify(sig));
const sig2 = si.signaturesUtiles(idx, { chemin: 'src/app2.js', exigences: 'utilise calcTotal' });
ok('R4c deterministe : deux appels donnent le meme texte', JSON.stringify(sig) === JSON.stringify(sig2));
ok('R4d un fichier n est jamais sa propre signature',
  si.signaturesUtiles(idx, { chemin: 'src/calcul.js', exigences: '' })
    .every((l) => l.indexOf('src/calcul.js') === -1));

// --- R5 : apercu sans ecriture --------------------------------------------
const d3 = projet();
const avant = sha(path.join(d3, 'src', 'calcul.js'));
const ap = si.apercuRenommage(d3, { de: 'calcTotal', vers: 'somme' });
ok('R5 l apercu compte les occurrences', ap.ok === true && ap.total === 5, 'total=' + ap.total);
ok('R5b l apercu liste les trois fichiers', ap.fichiers.length === 3,
  JSON.stringify(ap.fichiers.map((f) => f.chemin)));
ok('R5c l apercu montre les declarations', ap.declarations.length >= 2,
  JSON.stringify(ap.declarations));
ok('R5d l apercu n ecrit RIEN', sha(path.join(d3, 'src', 'calcul.js')) === avant);

// --- R6 : refus deterministes --------------------------------------------
ok('R6 symbole absent = refus explicite',
  si.apercuRenommage(d3, { de: 'inexistant', vers: 'x' }).ok === false);
ok('R6b collision de nom = refus',
  si.apercuRenommage(d3, { de: 'calcTotal', vers: 'CalcEngine' }).ok === false &&
  /existe deja/.test(si.apercuRenommage(d3, { de: 'calcTotal', vers: 'CalcEngine' }).raison));
ok('R6c nom invalide = refus', si.apercuRenommage(d3, { de: 'calcTotal', vers: '2x' }).ok === false);
ok('R6d nom identique = refus', si.apercuRenommage(d3, { de: 'calcTotal', vers: 'calcTotal' }).ok === false);

// --- R7 : application transactionnelle -----------------------------------
const r = si.appliquerRenommage(d3, { de: 'calcTotal', vers: 'somme' });
const txtCalcul = fs.readFileSync(path.join(d3, 'src', 'calcul.js'), 'utf8');
const txtApp = fs.readFileSync(path.join(d3, 'src', 'app.js'), 'utf8');
ok('R7 le renommage ecrit dans les trois fichiers', r.ok === true && r.modifies.length === 3,
  JSON.stringify(r.modifies));
ok('R7b la declaration et les usages sont renommes',
  /function somme\(/.test(txtCalcul) && /const somme = require/.test(txtApp));
ok('R7c les mots qui CONTIENNENT le nom sont intacts',
  /totalCalcTotal/.test(txtApp) && /totalCalcTotal/.test(txtApp.split('\n')[2] || ''), txtApp);
ok('R7d l ancien nom ne subsiste pas comme mot entier',
  !/(^|[^A-Za-z0-9_$])calcTotal([^A-Za-z0-9_$]|$)/.test(txtCalcul + txtApp));
ok('R7e aucune trace de transaction ouverte',
  require(path.join(SRC, 'transaction.js')).lister(d3).length === 0);

// --- R8 : echec en cours d ecriture = tout revient ------------------------
const d4 = projet();
fs.mkdirSync(path.join(d4, 'src', 'tardif'), { recursive: true });
fs.writeFileSync(path.join(d4, 'src', 'tardif', 'api.py'), 'def calcTotal(x):\n    return x\n');
const refs = new Map();
for (const f of ['src/calcul.js', 'src/app.js', 'src/tardif/api.py']) retenir(d4, f, refs);
function retenir(root, rel, m) { try { m.set(rel, sha(path.join(root, rel))); } catch (_) {} }
// Echec provoque sur le 3e fichier : son dossier devient non inscriptible
// APRES l apercu. Les deux premiers sont ecrits, le troisieme echoue, et tout
// doit revenir a l octet pres.
const ech = si.apercuRenommage(d4, { de: 'calcTotal', vers: 'somme' });
try { fs.chmodSync(path.join(d4, 'src', 'tardif'), 0o555); } catch (_) {}
const r8 = si.appliquerRenommage(d4, { de: 'calcTotal', vers: 'somme' });
try { fs.chmodSync(path.join(d4, 'src', 'tardif'), 0o755); } catch (_) {}
ok('R8 un echec au 3e fichier restaure tout le projet',
  r8.ok === false && (r8.modifies || []).length === 0 &&
  ['src/calcul.js', 'src/app.js', 'src/tardif/api.py'].every((f) => sha(path.join(d4, f)) === refs.get(f)),
  JSON.stringify({ ok: r8.ok, raison: r8.raison,
    sha: ['src/calcul.js', 'src/app.js', 'src/tardif/api.py']
      .map((f) => sha(path.join(d4, f)) === refs.get(f)) }));
ok('R8b l apercu avait bien vu les quatre fichiers', ech.ok === true && ech.fichiers.length === 4,
  JSON.stringify(ech.fichiers ? ech.fichiers.map((f) => f.chemin) : ech.raison));
ok('R8c aucune transaction ne reste ouverte',
  require(path.join(SRC, 'transaction.js')).lister(d4).length === 0);

// --- R9 / R10 : chemin normal + registre ---------------------------------
(async () => {
  const d5 = projet();
  const ctx = { root: d5, mode: 'build', run: { killFns: [], calls: [] }, sessionKill: [], lang: 'fr' };
  const sansAccord = await tools.executeTool(ctx, 'rename_symbol', { de: 'calcTotal', vers: 'somme' }, {});
  ok('R9 rename_symbol demande l approbation', sansAccord.status === 'need-approval',
    JSON.stringify(sansAccord).slice(0, 160));
  const ap5 = await tools.executeTool(ctx, 'rename_symbol', { de: 'calcTotal', vers: 'somme' },
    { preApproved: true });
  const data5 = ap5.data || (ap5.call && ap5.call.result) || {};
  ok('R9b sans apply, l outil ne fait qu un apercu',
    ap5.status === 'done' && data5.apercu && data5.apercu.total === 5 &&
    fs.readFileSync(path.join(d5, 'src', 'calcul.js'), 'utf8').indexOf('calcTotal') !== -1,
    JSON.stringify(ap5).slice(0, 200));
  const ap6 = await tools.executeTool(ctx, 'rename_symbol',
    { de: 'calcTotal', vers: 'somme', apply: true }, { preApproved: true });
  ok('R9c avec apply, le renommage est ecrit',
    ap6.status === 'done' &&
    fs.readFileSync(path.join(d5, 'src', 'calcul.js'), 'utf8').indexOf('somme') !== -1,
    JSON.stringify(ap6).slice(0, 200));

  const cap = (registry.CAPABILITIES || []).filter((c) => c.id === 'rename_symbol')[0];
  ok('R10 la capacite est declaree au registre avec un outil reel',
    !!cap && cap.tool === 'rename_symbol' && !!tools.TOOLS[cap.tool]);
  ok('R10b formulations FR et EN',
    cap.phrases.some((p) => /renomme/i.test(p)) && cap.phrases.some((p) => /\brename\b/i.test(p)));
  ok('R10c visible dans la liste generee', registry.helpText({}).indexOf(cap.libelle) !== -1);
  ok('R10d approbation obligatoire', cap.approbation === 'toujours');
  ok('R10e routage FR', cap2.reconnaitre('renomme calcTotal en somme').tool === 'rename_symbol');
  ok('R10f routage EN', cap2.reconnaitre('rename calcTotal to somme').tool === 'rename_symbol');
  const q = cap2.reconnaitre('renomme truc');
  ok('R10g demande incomplete = question', q.handled === true && q.question === true && !!q.text);
  ok('R10h renommer un FICHIER n est pas capture (c est rename, pas rename_symbol)',
    cap2.reconnaitre('renomme le fichier a.js en b.js').handled === false);

  // --- R11 : module autonome ---------------------------------------------
  const src = fs.readFileSync(path.join(SRC, 'symbolIndex.js'), 'utf8');
  ok('R11 stdlib pure, aucun reseau',
    !/require\('(http|https|net|dns|tls|child_process)'\)/.test(src) && !/fetch\s*\(/.test(src) &&
    !/npx|npm install/.test(src.replace(/^\s*\*.*$/gm, '')));
  ok('R11b ASCII', !/[^\x00-\x7F]/.test(src));
  ok('R11c chantier utilise l index pour les fiches',
    /signaturesIndex/.test(fs.readFileSync(path.join(SRC, 'chantier.js'), 'utf8')) &&
    typeof chantier.executer === 'function');

  console.log('\nRESULTAT : ' + (n - ko) + ' passed, ' + ko + ' failed');
  process.exit(ko ? 1 : 0);
})();
