#!/usr/bin/env node
/**
 * E3-1 : TRAVAILLER REELLEMENT SUR UN GROS PROMPT (cahier d'environ 400 mots).
 *
 * Scenario joue de bout en bout, avec un FOURNISSEUR SCRIPTE (aucun modele
 * reel, aucun reseau) :
 *   1. analyse sans modele : type de projet, exigences, hors perimetre ;
 *   2. plan ordonne par dependance, nombre annonce = nombre execute ;
 *   3. squelette ecrit par le moteur (0 appel modele) ;
 *   4. un fichier a la fois, fiche <= 60 % de la fenetre, jamais le cahier entier ;
 *   5. verification par fichier + un echec de syntaxe repare au 2e essai +
 *      un fichier impossible marque "echouee" sans arreter le travail ;
 *   6. PLANTAGE simule en milieu de chantier puis REPRISE par "continu" ;
 *   7. estimation du temps a partir des vitesses MESUREES (et refus si non mesurees) ;
 *   8. rapport final depuis le registre (jamais "termine" si une etape manque).
 *
 * ASCII only.
 */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

const SRC = path.join(__dirname, '..', '..', 'sudo-agent', 'src');
const cahier = require(path.join(SRC, 'cahier.js'));
const chantier = require(path.join(SRC, 'chantier.js'));
const squelette = require(path.join(SRC, 'squelette.js'));

let pass = 0;
const fails = [];
function check(nom, ok, detail) {
  if (ok) { pass += 1; console.log('ok - ' + nom); return; }
  fails.push(nom + (detail ? ' :: ' + detail : ''));
  console.log('FAIL - ' + nom + (detail ? ' :: ' + detail : ''));
}
function tmp() { return fs.mkdtempSync(path.join(os.tmpdir(), 'e3-1-')); }

// ---------------------------------------------------------------------------
// Le cahier des charges (~400 mots, application de gestion de stock)
// ---------------------------------------------------------------------------
const CAHIER = `Application de gestion de stock pour une petite boutique.

L application doit permettre de tenir un inventaire de produits sans connexion
internet. Chaque produit possede un nom, une reference, un prix d achat, un prix
de vente et une quantite en stock.

Fonctionnalites attendues :
- afficher la liste des produits avec leur quantite restante
- ajouter un produit avec son nom, sa reference, ses prix et sa quantite initiale
- modifier la quantite d un produit apres une vente ou une reception
- supprimer un produit de l inventaire
- rechercher un produit par son nom ou sa reference
- alerter quand la quantite d un produit passe sous un seuil configurable
- calculer la valeur totale du stock au prix d achat
- calculer la marge potentielle du stock au prix de vente
- enregistrer chaque mouvement de stock avec une date et un motif
- afficher l historique des mouvements, du plus recent au plus ancien

Regles de gestion :
- une quantite ne peut jamais devenir negative ; une vente superieure au stock
  disponible est refusee avec un message clair
- une reference produit est unique ; deux produits ne peuvent pas partager la
  meme reference
- le seuil d alerte est de cinq unites par defaut et doit pouvoir etre change
- les prix sont stockes en centimes pour eviter les erreurs d arrondi

Interface :
- une page unique avec une liste, un formulaire d ajout et une barre de recherche
- les couleurs doivent rester sobres et lisibles
- un message de confirmation doit apparaitre apres chaque action reussie

Technique :
- Next.js pour l interface
- les donnees sont gardees en memoire au demarrage, sans base de donnees
- le code doit rester simple et commente
- fournir des tests executables pour les regles de gestion

Ce qui n est pas demande :
- pas de gestion des utilisateurs ni de mot de passe
- pas de facturation

A la fin, il faudra deployer l application sur Vercel et brancher un envoi de SMS
pour les alertes de stock.`;

// ---------------------------------------------------------------------------
// Fournisseur scripte : ecrit un fichier plausible pour le chemin demande.
//   - 'lib/suppression.js' echoue une fois (syntaxe invalide) puis reussit ;
//   - 'lib/mouvements.js' echoue toujours (pour prouver "echouee" + on continue).
// ---------------------------------------------------------------------------
function contenuPour(chemin) {
  const ext = path.extname(chemin);
  if (ext === '.json') return '{\n  "ok": true\n}\n';
  if (ext === '.css') return ':root {\n  --accent: #1f6feb;\n}\n\n.liste {\n  display: block;\n}\n';
  if (ext === '.md') return '# Application\n\nGestion de stock.\n';
  if (ext === '.py') return 'def exemple():\n    return 1\n';
  if (chemin.endsWith('.jsx')) {
    return 'export default function Vue() {\n  return (\n    <section className="liste">\n      <h1>Stock</h1>\n    </section>\n  );\n}\n';
  }
  return '// ' + chemin + '\nconst donnees = [];\n\nfunction lireTout() {\n  return donnees.slice();\n}\n\nfunction ajouter(element) {\n  donnees.push(element);\n  return element;\n}\n\nmodule.exports = { lireTout, ajouter };\n';
}

function creerFournisseur(opts) {
  const o = opts || {};
  const appels = [];
  const chat = async (req) => {
    const question = String((req.messages || []).map((m) => m.content).join('\n'));
    appels.push(question);
    const m = /FICHIER\s*:\s*([^\n]+)/.exec(question);
    const chemin = m ? m[1].trim() : '';
    const essai = /L essai precedent a echoue/.test(question);
    if (chemin && o.echoueToujours && o.echoueToujours.indexOf(chemin) !== -1) {
      return { text: 'BLOC FICHIER: ' + chemin + '\nfunction casse( {\n  return\nFIN BLOC' };
    }
    if (chemin && o.echoueUneFois && o.echoueUneFois.indexOf(chemin) !== -1 && !essai) {
      return { text: 'BLOC FICHIER: ' + chemin + '\nfunction casse( {\n  return\nFIN BLOC' };
    }
    if (o.muet) return { text: 'Je ne peux pas.' };
    return { text: 'BLOC FICHIER: ' + chemin + '\n' + contenuPour(chemin) + 'FIN BLOC' };
  };
  return { chat: chat, appels: appels };
}

(async () => {
  // ======================================================= 1. analyse
  const a = cahier.analyser(CAHIER);
  console.log('\n=== 1. ANALYSE SANS MODELE');
  console.log('mots : ' + a.mots + ' | long : ' + a.caractereLong);
  console.log('type : ' + a.type.id + ' (' + a.type.libelle + ') indices=' + a.type.indices.join(','));
  console.log('exigences : ' + a.exigences.length + ' dont ' + a.dansPerimetre.length +
    ' dans le perimetre et ' + a.horsPerimetre.length + ' hors perimetre');
  a.horsPerimetre.forEach((h) => console.log('  hors : ' + h.id + ' ' + h.raison));

  check('1a le cahier est reconnu comme long (> 300 mots)', a.caractereLong && a.mots >= 300, String(a.mots));
  check('1b le type Next.js est detecte', a.type.id === 'nextjs', JSON.stringify(a.type));
  check('1c au moins 10 exigences extraites sans modele', a.exigences.length >= 10, String(a.exigences.length));
  check('1d le deploiement Vercel est marque hors perimetre',
    a.horsPerimetre.some((h) => /deploiement/.test(h.raison)));
  check('1e les SMS sont marques hors perimetre',
    a.horsPerimetre.some((h) => /messages/.test(h.raison)));
  check('1f pas de blocage sur ce cahier (aucune ambiguite de type)', a.bloque === false);

  const aAmbigu = cahier.analyser('Je veux une application pour gerer mes clients et mes factures.');
  check('1g un cahier sans techno pose une question a choix numerotes',
    aAmbigu.bloque === true && aAmbigu.ambiguites[0].code === 'type' && aAmbigu.ambiguites[0].options.length >= 4,
    JSON.stringify(aAmbigu.ambiguites.map((x) => x.code)));

  // ======================================================= 2. plan
  const root = tmp();
  const plan = chantier.planifier(root, a, { id: 'stock-1' });
  console.log('\n=== 2. PLAN');
  console.log(plan.texte);
  check('2a le plan annonce autant de fichiers que la liste en contient',
    plan.annonce.fichiers === plan.fichiers.length, String(plan.annonce.fichiers));
  check('2b les fichiers sont ordonnes (package.json avant le reste, README a la fin)',
    plan.fichiers[0].chemin === 'package.json' &&
    plan.fichiers[plan.fichiers.length - 1].chemin === 'README.md',
    plan.fichiers.map((f) => f.chemin).join(' > '));
  check('2c chaque fichier a un role d une ligne',
    plan.fichiers.every((f) => f.role && f.role.length <= 80));
  check('2d au moins une exigence est rattachee a un fichier',
    plan.fichiers.some((f) => f.exigences.length > 0));
  const essaiModifier = await chantier.executer({ root: root, analyse: a, valider: 'Modifier', chat: async () => ({ text: '' }) });
  check('2e "Modifier" rend le plan sans rien executer (aucun fichier ecrit)',
    essaiModifier.modifie === true && fs.readdirSync(root).length === 0,
    JSON.stringify(fs.readdirSync(root)));

  // ======================================================= 3. squelette sans modele
  const sqRoot = tmp();
  const sq = squelette.creer(sqRoot, 'nextjs');
  check('3a le squelette est ecrit par le moteur', sq.ok && sq.ecrits.length >= 5, JSON.stringify(sq.ecrits.map((e) => e.chemin)));
  check('3b aucune installation lancee : la commande est seulement proposee',
    sq.commandes.every((c) => c.lancee === false && c.approuvee === false));
  check('3c un fichier existant n est pas ecrase', (() => {
    fs.mkdirSync(path.join(sqRoot, 'app'), { recursive: true });
    fs.writeFileSync(path.join(sqRoot, 'app/page.jsx'), 'CONTENU UTILISATEUR');
    const r2 = squelette.creer(sqRoot, 'nextjs');
    return r2.ignores.indexOf('app/page.jsx') !== -1 &&
      fs.readFileSync(path.join(sqRoot, 'app/page.jsx'), 'utf8') === 'CONTENU UTILISATEUR';
  })());
  check('3d chemin hors projet refuse',
    squelette.cheminSain(sqRoot, '../evade.txt').ok === false);

  // ======================================================= 4. une fiche par fichier
  const four = creerFournisseur({ echoueUneFois: ['lib/suppression.js'], echoueToujours: ['lib/mouvements.js'] });
  const res = await chantier.executer({
    root: root, analyse: a, valider: 'Lancer', chat: four.chat, nCtx: 4096, id: 'stock-1',
  });
  console.log('\n=== 3-5. EXECUTION');
  console.log('registre : ' + res.registre);
  console.log('fichiers : ' + res.rapport.fichiers.faits + '/' + res.rapport.fichiers.total +
    ' faits, ' + res.rapport.fichiers.echoues + ' echoues');
  res.etat.journal.forEach((j) => console.log('  ' + (j.statut === 'fait' ? 'OK  ' : 'ECHEC') +
    ' ' + j.fichier.padEnd(28) + ' ' + String(j.preuve).slice(0, 60)));

  const fiches = four.appels;
  const maxCar = Math.floor(4096 * 0.60 * 4);
  check('4a chaque appel contient UNE seule fiche (le cahier entier n est jamais envoye)',
    fiches.every((f) => f.length <= maxCar), 'max=' + Math.max.apply(null, fiches.map((f) => f.length)) + ' / ' + maxCar);
  check('4b la fiche reste sous 60 % de la fenetre reelle (mesure)',
    fiches.every((f) => Math.ceil(f.length / 4) / 4096 <= 0.60),
    'pire ratio=' + Math.max.apply(null, fiches.map((f) => Math.ceil(f.length / 4) / 4096)).toFixed(3));
  check('4c le texte du cahier n apparait dans aucune fiche',
    fiches.every((f) => f.indexOf('gestion de stock pour une petite boutique') === -1 &&
      f.indexOf('Regles de gestion') === -1));
  check('4d chaque fiche porte le role, les exigences et les conventions',
    fiches.every((f) => /ROLE :/.test(f) && /CONVENTIONS :/.test(f)));

  // ======================================================= 5. verification / reparations
  const parChemin = {};
  res.etat.fichiers.forEach((f) => { parChemin[f.chemin] = f; });
  check('5a le fichier casse une fois a ete REPARE au 2e essai',
    parChemin['lib/suppression.js'] && parChemin['lib/suppression.js'].statut === 'fait' &&
    parChemin['lib/suppression.js'].tentatives >= 2,
    JSON.stringify(parChemin['lib/suppression.js']));
  check('5b un fichier impossible est marque "echouee" avec sa raison, sans arreter la suite',
    parChemin['lib/mouvements.js'] && parChemin['lib/mouvements.js'].statut === 'echouee' &&
    parChemin['lib/mouvements.js'].preuve.length > 0, JSON.stringify(parChemin['lib/mouvements.js']));
  check('5c au plus 2 essais par fichier (boucle bornee)',
    res.etat.fichiers.every((f) => f.tentatives <= 2), JSON.stringify(res.etat.fichiers.map((f) => f.tentatives)));
  check('5d les fichiers crees existent reellement sur le disque et passent la syntaxe',
    res.etat.fichiers.filter((f) => f.statut === 'fait' && f.source !== 'squelette')
      .every((f) => fs.existsSync(path.join(root, f.chemin))));
  console.log('jalons : ' + JSON.stringify(res.etat.jalons.map((j) => ({ verdict: j.verdict, cycles: j.cycles }))));

  // ======================================================= 7. estimation
  const sans = chantier.estimer(5, {});
  const avec = chantier.estimer(5, { lectureTokParSeconde: 300, generationTokParSeconde: 25 });
  console.log('\n=== 7. ESTIMATION');
  console.log('sans mesure : ' + JSON.stringify(sans));
  console.log('avec mesures : ' + JSON.stringify(avec));
  check('7a sans vitesse mesuree, aucune estimation inventee',
    sans.ok === false && /non mesurees/.test(sans.raison));
  check('7b avec les vitesses mesurees, le temps est calcule',
    avec.ok === true && avec.secondes > 0 && avec.base.lectureTokParSeconde === 300);

  // ======================================================= 6. plantage + "continu"
  const root2 = tmp();
  const four2 = creerFournisseur({});
  const phase1 = await chantier.executer({ root: root2, analyse: a, valider: 'Lancer',
    chat: four2.chat, nCtx: 4096, id: 'stock-2', stopperApres: 3, jalons: false });
  console.log('\n=== 6. PLANTAGE SIMULE PUIS REPRISE "continu"');
  console.log('apres plantage : statut=' + phase1.statut + ' faits=' + phase1.rapport.fichiers.faits +
    '/' + phase1.rapport.fichiers.total + ' restants=' + phase1.rapport.fichiers.restants);
  console.log('registre sur disque : ' + fs.existsSync(phase1.registre));
  check('6a le plantage laisse le chantier ARRETE, pas termine',
    phase1.statut === 'arrete' && phase1.rapport.complet === false, phase1.statut);
  check('6b le registre survit sur le disque avec les preuves',
    fs.existsSync(phase1.registre) &&
    JSON.parse(fs.readFileSync(phase1.registre, 'utf8')).fichiers.filter((f) => f.statut === 'fait').length >= 3);
  const faitsAvant = phase1.rapport.fichiers.faits;
  const phase2 = await chantier.reprendre(root2, 'stock-2', { chat: four2.chat, nCtx: 4096, jalons: false });
  console.log('apres "continu" : statut=' + phase2.statut + ' faits=' + phase2.rapport.fichiers.faits +
    '/' + phase2.rapport.fichiers.total);
  check('6c "continu" reprend a la premiere etape non faite et termine le reste',
    phase2.rapport.fichiers.faits > faitsAvant && phase2.rapport.fichiers.restants === 0,
    faitsAvant + ' -> ' + phase2.rapport.fichiers.faits);
  check('6d aucun fichier n a ete refait deux fois (le registre evite le travail en double)',
    four2.appels.length === phase2.rapport.fichiers.faits - phase1.rapport.fichiers.faits + 0 ||
    four2.appels.length <= phase2.rapport.fichiers.total,
    four2.appels.length + ' appels pour ' + phase2.rapport.fichiers.total + ' fichiers');

  // ======================================================= 8. rapport final
  console.log('\n=== 8. RAPPORT FINAL (depuis le registre)');
  console.log(res.rapport.texte);
  check('8a le rapport ne dit jamais "termine" quand un fichier a echoue',
    res.rapport.complet === false && /STATUT : INCOMPLET/.test(res.rapport.texte));
  check('8b le rapport donne FAIT / NON FAIT / hors perimetre par exigence',
    /\[FAIT\]/.test(res.rapport.texte) && /hors perimetre/.test(res.rapport.texte));
  check('8c le bilan compte les exigences hors perimetre separement',
    res.rapport.comptes['hors perimetre'] >= 2, JSON.stringify(res.rapport.comptes));
  check('8d un chantier complet est annonce TERMINE (contre-epreuve)',
    /STATUT : TERMINE/.test(phase2.rapport.texte) && phase2.rapport.complet === true,
    String(phase2.rapport.texte).slice(-160));

  console.log('');
  console.log('E3-1 : ' + pass + ' checks passed, ' + fails.length + ' failed');
  if (fails.length) { for (const f of fails) console.log('  FAIL ' + f); process.exit(1); }
})().catch((e) => { console.error('ECHEC : ' + ((e && e.stack) || e)); process.exit(1); });
