/**
 * SUDO STUDIO - E4-10 : prompt d'un chantier de 6 fichiers, mesure et cache.
 *
 * Prouve, moteur seul (aucun reseau, aucun modele reel) :
 *   R1 le prefixe stable est IDENTIQUE A L'OCTET pour les 6 fiches et il est
 *      EN TETE de chaque prompt envoye ;
 *   R2 la contre-epreuve montre ce que le prefixe apporte : sans lui, le
 *      prefixe commun entre deux prompts est bien plus court ;
 *   R3 le prefixe ne contient aucune donnee volatile (deux constructions
 *      successives donnent la meme empreinte) ;
 *   R4 la concurrence est DECLAREE par le profil et vaut 1 par defaut :
 *      comportement inchange (un fichier a la fois, ordre du plan) ;
 *   R5 avec une concurrence > 1, seuls des fichiers de MEME RANG partent
 *      ensemble, et les ecritures restent sequentielles ;
 *   R6 le resultat est le meme quel que soit le reglage : memes fichiers
 *      ecrits, meme contenu, memes statuts (determinisme) ;
 *   R7 les mesures sont rendues (prefixe, constructions, groupes) et le banc
 *      scripts/ci/prompt-bench.js les produit avec les colonnes NON MESURE ;
 *   R8 aucune regression quand aucun prefixe n'est fourni (ancienne fiche).
 */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..', '..');
const SRC = path.join(ROOT, 'sudo-agent', 'src');
const chantier = require(path.join(SRC, 'chantier.js'));
const cahier = require(path.join(SRC, 'cahier.js'));
const modelProfiles = require(path.join(SRC, 'modelProfiles.js'));
const squelette = require(path.join(SRC, 'squelette.js'));

let n = 0, ko = 0;
function ok(nom, cond, detail) {
  n += 1;
  if (cond) { console.log('ok - ' + nom); return; }
  ko += 1;
  console.log('FAIL - ' + nom + (detail ? ' : ' + detail : ''));
}
function tmp(p) { return fs.mkdtempSync(path.join(os.tmpdir(), p + '-')); }
function lire10(p) { try { return fs.readFileSync(p, 'utf8'); } catch (_) { return ''; } }

const CAHIER = [
  'Je veux une application de gestion de stock en Next.js.',
  'Le stock doit etre mis a jour apres chaque vente.',
  'Une vente superieure au stock disponible est refusee avec un message clair.',
  'Un seuil d alerte previent quand un produit passe sous cinq unites.',
  'Chaque mouvement de stock est historise avec la date et la quantite.',
  'Les produits ont une reference unique, un nom et un prix.',
  'Une page liste les produits avec leur stock restant.',
  'Une page enregistre une vente et une entree de stock.',
  'Les donnees sont dans un fichier JSON local, sans base de donnees.',
  'Le projet demarre avec npm run dev sans installation supplementaire.',
].join('\n');

const SIX = [
  'routes/ventes.js', 'routes/stock.js',
  'lib/regles.js', 'lib/alertes.js', 'lib/rapports.js',
  'tests/stock.test.js',
];

function fournisseur(opts) {
  const o = opts || {};
  const appels = [];
  let i = 0;
  const chat = async (req) => {
    i += 1;
    const q = String((req && req.messages && req.messages[0] && req.messages[0].content) || '');
    const m = /FICHIER : (\S+)/.exec(q);
    const chemin = m ? m[1] : 'inconnu' + i;
    appels.push({ n: i, chemin: chemin, texte: q, octets: Buffer.byteLength(q, 'utf8') });
    if (o.delaiMs) await new Promise((r) => setTimeout(r, o.delaiMs));
    // Contenu CJS volontairement : il doit passer le controle de syntaxe aussi
    // bien sur Node 18 (CI) que sur Node 20, et pour un .js comme pour les
    // autres extensions du chantier.
    const contenu = /\.(json)$/.test(chemin) ? '{ "ok": true }\n'
      : (/\.(md)$/.test(chemin) ? '# ' + chemin + '\n' : '// ' + chemin + '\nmodule.exports = { ok: true };\n');
    return { text: 'BLOC FICHIER: ' + chemin + '\n```\n' + contenu + '```\nFIN BLOC' };
  };
  return { chat: chat, appels: appels };
}

function preparer(root, analyse) {
  const plan = chantier.planifier(root, analyse, { id: 'e410' });
  const ex = (analyse.dansPerimetre || []).slice(0, 6).map((e) => e.id);
  chantier.enregistrer(root, {
    id: 'e410', cree: new Date().toISOString(), version: 1, analyse: analyse, plan: plan,
    fichiers: SIX.map((c, k) => ({ chemin: c, role: 'role de ' + c, exigences: ex.slice(k, k + 1),
      source: 'plan', statut: 'a_faire', preuve: '', tentatives: 0, ms: 0 })),
    jalons: [], statut: 'en_cours', actifMs: 0, pauses: 0, tours: 0,
    exigences: (analyse.dansPerimetre || []).map((e) => ({ id: e.id, texte: e.texte,
      statut: 'a_faire', fichiers: [], preuve: '' })),
    journal: [],
  });
  return plan;
}

(async function main() {
  const analyse = cahier.analyser(CAHIER);
  ok('R0 le cahier est reconnu (type Next.js, exigences extraites)',
    analyse.type.id === 'nextjs' && analyse.exigences.length >= 8, String(analyse.exigences.length));

  // --- R1 / R2 : prefixe identique a l'octet et en tete --------------------
  const rootA = tmp('e410a');
  preparer(rootA, analyse);
  const fourA = fournisseur({});
  const resA = await chantier.executer({ root: rootA, analyse: analyse, id: 'e410',
    valider: 'Lancer', chat: fourA.chat, nCtx: 4096, jalons: false });
  const mp = resA.mesuresPrompt || {};
  ok('R1 le chantier de 6 fichiers demande 6 appels modele',
    fourA.appels.length === 6, String(fourA.appels.length));
  ok('R1b le moteur annonce le prefixe stable',
    mp.prefixeOctets > 0 && /^[0-9a-f]{12}$/.test(String(mp.prefixeEmpreinte)), JSON.stringify(mp));
  const octets = mp.prefixeOctets;
  const tete = fourA.appels[0].texte.slice(0, octets);
  ok('R1c le prefixe est EN TETE de chaque prompt',
    fourA.appels.every((a) => a.texte.indexOf(tete) === 0), 'octets=' + octets);
  ok('R1d le prefixe est identique a l octet pour les 6 prompts',
    fourA.appels.every((a) => Buffer.from(a.texte, 'utf8').slice(0, octets).toString('utf8') === tete));
  let communSansPrefixe = null;
  const ficheSans = chantier.fiche({ chemin: 'a.js', role: 'r', exigences: [{ id: 'E1', texte: 'x' }],
    signatures: ['a : f'], conventions: ['c'], nCtx: 4096 });
  const ficheSans2 = chantier.fiche({ chemin: 'b.js', role: 'r2', exigences: [], signatures: [],
    conventions: ['c'], nCtx: 4096 });
  let i = 0;
  while (i < ficheSans.texte.length && ficheSans.texte[i] === ficheSans2.texte[i]) i += 1;
  communSansPrefixe = Buffer.byteLength(ficheSans.texte.slice(0, i), 'utf8');
  ok('R2 contre-epreuve : sans prefixe, le debut commun est bien plus court',
    communSansPrefixe < octets, 'sans=' + communSansPrefixe + ' avec=' + octets);

  // --- R3 : aucune donnee volatile ----------------------------------------
  const p1 = chantier.prefixeFiche({ conventions: ['ES modules', 'aucune dependance'] });
  const p2 = chantier.prefixeFiche({ conventions: ['ES modules', 'aucune dependance'] });
  ok('R3 deux constructions donnent la meme empreinte (aucun horodatage)',
    p1.empreinte === p2.empreinte && p1.texte === p2.texte);
  ok('R3b le prefixe ne contient ni date, ni RAM, ni compteur',
    !/20[0-9]{2}-[0-9]{2}-[0-9]{2}T/.test(p1.texte) && !/ram|RAM|libre/.test(p1.texte));

  // --- R4 : concurrence declaree par les profils ---------------------------
  const concs = {};
  for (const pid of ['petit', 'standard', 'grand', 'lointain', 'externe', 'prudent', 'inexistant']) {
    concs[pid] = modelProfiles.concurrence(pid);
  }
  ok('R4 tous les profils livrent une concurrence (defaut 1)',
    ['petit', 'standard', 'grand', 'externe', 'prudent'].every((p) => concs[p] === 1),
    JSON.stringify(concs));
  ok('R4b un profil inconnu rend 1 (jamais plus)', concs.inexistant === 1);
  ok('R4c la concurrence est bornee', (() => {
    const raw = JSON.parse(fs.readFileSync(modelProfiles.FILE, 'utf8'));
    const avant = raw.profils.standard.concurrence;
    raw.profils.standard.concurrence = 9;
    const f = path.join(tmp('e410prof'), 'p.json');
    fs.writeFileSync(f, JSON.stringify(raw));
    modelProfiles.reload(f);
    const v = modelProfiles.concurrence('standard');
    modelProfiles.reload();
    const raw2 = JSON.parse(fs.readFileSync(modelProfiles.FILE, 'utf8'));
    return v >= 1 && v <= 4 && avant !== undefined && raw2.profils.standard.concurrence === avant;
  })(), JSON.stringify(concs));

  // --- R4d : concurrence 1 = un fichier a la fois, ordre du plan ----------
  const rootB = tmp('e410b');
  preparer(rootB, analyse);
  const fourB = fournisseur({});
  const resB = await chantier.executer({ root: rootB, analyse: analyse, id: 'e410',
    valider: 'Lancer', chat: fourB.chat, nCtx: 4096, jalons: false, concurrence: 1 });
  ok('R4d concurrence 1 : un groupe par fichier, aucun appel en parallele',
    resB.mesuresPrompt.groupes === 6 && resB.mesuresPrompt.appelsParalleles === 0,
    JSON.stringify(resB.mesuresPrompt));
  ok('R4e concurrence 1 : l ordre des appels suit le plan',
    fourB.appels.map((a) => a.chemin).join(',') === SIX.join(','),
    fourB.appels.map((a) => a.chemin).join(','));

  // --- R5 : concurrence 2 = meme rang seulement --------------------------
  const rootC = tmp('e410c');
  preparer(rootC, analyse);
  const fourC = fournisseur({});
  const resC = await chantier.executer({ root: rootC, analyse: analyse, id: 'e410',
    valider: 'Lancer', chat: fourC.chat, nCtx: 4096, jalons: false, concurrence: 2 });
  const mpC = resC.mesuresPrompt || {};
  ok('R5 avec concurrence 2, des groupes sont formes', mpC.groupes < 6 && mpC.appelsParalleles >= 1,
    JSON.stringify(mpC));
  ok('R5b le nombre d appels reste le meme (6 fichiers, 6 appels)',
    fourC.appels.length === 6, String(fourC.appels.length));
  // Deux fichiers de meme rang partent ensemble : leurs deux appels sont
  // arrives avant que le second soit ecrit.
  const ordre = fourC.appels.map((a) => a.chemin);
  ok('R5c deux fichiers de meme rang sont demandes dans le meme groupe',
    ordre.indexOf('lib/regles.js') !== -1 && ordre.indexOf('lib/alertes.js') !== -1 &&
    Math.abs(ordre.indexOf('lib/regles.js') - ordre.indexOf('lib/alertes.js')) === 1,
    ordre.join(','));
  ok('R5d les rangs ne sont jamais melanges dans un groupe (routes avant lib)',
    ordre.indexOf('routes/ventes.js') < ordre.indexOf('lib/regles.js'), ordre.join(','));

  // --- R6 : determinisme ---------------------------------------------------
  const lireArbre = (root) => {
    const out = {};
    for (const f of SIX) {
      try { out[f] = fs.readFileSync(path.join(root, f), 'utf8'); } catch (_) { out[f] = 'ABSENT'; }
    }
    return out;
  };
  const aA = lireArbre(rootA), aB = lireArbre(rootB), aC = lireArbre(rootC);
  ok('R6 les six fichiers sont ecrits dans les trois executions',
    SIX.every((f) => aA[f] !== 'ABSENT' && aB[f] !== 'ABSENT' && aC[f] !== 'ABSENT'));
  ok('R6b le contenu est identique quel que soit le reglage de concurrence',
    JSON.stringify(aA) === JSON.stringify(aB) && JSON.stringify(aA) === JSON.stringify(aC));
  ok('R6c les statuts finaux sont identiques',
    resA.statut === resB.statut && resA.statut === resC.statut,
    [resA.statut, resB.statut, resC.statut].join(' / '));
  ok('R6d le meme nombre de tours modele', resA.etat.tours === 6 && resB.etat.tours === 6 &&
    resC.etat.tours === 6, [resA.etat.tours, resB.etat.tours, resC.etat.tours].join(','));

  // --- R7 : le banc rend des chiffres, et dit ce qu'il ne mesure pas ------
  const banc = path.join(ROOT, 'scripts', 'ci', 'prompt-bench.js');
  const sortieJson = path.join(tmp('e410bench'), 'banc.json');
  const r = spawnSync(process.execPath, [banc, '--json', '--sortie', sortieJson], { encoding: 'utf8' });
  ok('R7 le banc s execute', r.status === 0, String(r.status) + ' ' + String(r.stderr).slice(0, 200));
  let b = null;
  try { b = JSON.parse(fs.readFileSync(sortieJson, 'utf8')); } catch (_) { b = null; }
  ok('R7b le banc ecrit un JSON lisible', !!b && !!b.prefixe && !!b.execution);
  ok('R7c le banc mesure le prefixe et son identite a l octet',
    b.prefixe.octets > 0 && b.prefixe.identiqueAlOctet === true && b.prefixe.enTete === true,
    JSON.stringify(b.prefixe).slice(0, 200));
  ok('R7d le banc compare avant / apres', typeof b.prefixe.communAvantOctets === 'number' &&
    b.prefixe.communApresOctets > b.prefixe.communAvantOctets,
    b.prefixe.communAvantOctets + ' -> ' + b.prefixe.communApresOctets);
  ok('R7e le banc mesure l execution (6 appels) et donne un chiffre avant/apres',
    b.execution.sequentiel.appels === 6 && typeof b.execution.gainMs === 'number',
    JSON.stringify(b.execution).slice(0, 200));
  ok('R7f le banc declare explicitement ce qui n est pas mesure',
    Array.isArray(b.nonMesure) && b.nonMesure.some((x) => /prompt eval/.test(x)));
  ok('R7g la concurrence des profils est publiee', !!b.concurrenceProfils &&
    b.concurrenceProfils.standard === 1);

  // --- R8 : aucune regression sans prefixe --------------------------------
  const sans = chantier.fiche({ chemin: 'x.js', role: 'r', exigences: [], signatures: [],
    conventions: ['ES modules'], nCtx: 4096 });
  ok('R8 sans prefixe, la fiche garde son ancien en-tete',
    sans.texte.indexOf('Tu ecris UN SEUL fichier.') === 0 && sans.prefixeOctets === 0,
    sans.texte.slice(0, 60));
  const avec = chantier.fiche({ chemin: 'x.js', role: 'r', exigences: [], signatures: [],
    conventions: ['ES modules'], nCtx: 4096, prefixe: p1.texte });
  ok('R8b avec prefixe, la partie stable est en tete et complete',
    avec.texte.indexOf('INTERDIT :') !== -1 && avec.prefixeOctets === p1.octets);
  ok('R8c le squelette reste ecrit par le moteur sans appel modele',
    squelette.fichiersDuModele('nextjs').length >= 5);

  // --- la page dediee existe et porte les chiffres -------------------------
  const page = lire10(path.join(ROOT, 'docs', 'E4-10-PROMPT.md'));
  ok('R7h la page E4-10 existe et donne le prefixe mesure',
    /232 octets/.test(page) && /97 octets/.test(page), page.slice(0, 80));
  ok('R7i la page ne pollue pas la page generee du banc',
    lire10(path.join(ROOT, 'docs', 'AGENT-BENCH.md')).indexOf('E4-10') === -1);

  // --- ASCII / autonomie --------------------------------------------------
  ok('R9 le banc est ASCII et sans reseau',
    !/[^\x00-\x7F]/.test(fs.readFileSync(banc, 'utf8')) &&
    !/require\('(http|https|net|dns|tls)'\)/.test(fs.readFileSync(banc, 'utf8')));

  console.log('\nRESULTAT : ' + (n - ko) + ' passed, ' + ko + ' failed');
  process.exit(ko ? 1 : 0);
})().catch((e) => {
  console.log('CRASH : ' + String((e && e.stack) || e).slice(0, 800));
  process.exit(1);
});
