'use strict';
/**
 * E3-1 : TRAVAILLER REELLEMENT SUR UN GROS PROMPT (cahier des charges).
 *
 * Chaine complete, sans jamais envoyer le cahier entier au modele :
 *   1. ANALYSE deterministe (cahier.js) -> exigences + type de projet ;
 *   2. PLAN -> fichiers ordonnes par dependance, avec role, exigences
 *      couvertes et nombre annonce ; l'utilisateur valide (Lancer / Modifier) ;
 *   3. SQUELETTE ecrit par le moteur (squelette.js), sans modele ;
 *   4. UN FICHIER A LA FOIS : fiche courte (role, exigences, signatures des
 *      voisins, conventions) -> un seul bloc guide -> application fiable
 *      (editReliable) -> verification (existence + syntaxe) -> au plus UNE
 *      reparation avec l'erreur REELLE, puis "echouee" et on continue ;
 *   5. JALONS : build / lint / tests detectes (verifyLoop), 2 cycles maximum ;
 *   6. REGISTRE sur disque (exigence -> fichier -> statut -> preuve), ecrit
 *      APRES chaque etape : un plantage, un redemarrage du runtime ou une veille
 *      ne perd rien, "continu" reprend a la premiere etape non faite ;
 *   7. TEMPS : estimation calculee sur les vitesses MESUREES (lecture du prompt
 *      et generation) ; sans mesure, l'estimation est dite "non mesuree" ;
 *      le compteur ne court que pendant l'activite (pause exclue) ;
 *   8. RAPPORT FINAL depuis le registre : FAIT / PARTIEL / NON FAIT / hors
 *      perimetre. Jamais "termine" si une etape n'est pas faite.
 *
 * ASCII only. Testable sans reseau ni modele reel : `chat` est injecte.
 */

const fs = require('fs');
const path = require('path');

const cahier = require('./cahier');
const squelette = require('./squelette');
const guided = require('./guided');
const edit = require('./editReliable');
const verify = require('./verifyLoop');
const transaction = require('./transaction');
const symbolIndex = require('./symbolIndex'); // E4-7 : index lexical du projet
const stateDir = require('./stateDir');

// --------------------------------------------------------------- registre
function dossier(root) { return stateDir.paths(root).jobs; }
function cheminRegistre(root, id) { return path.join(dossier(root), 'chantier-' + String(id).replace(/[^A-Za-z0-9_-]/g, '_') + '.json'); }

function charger(root, id) {
  try {
    const p = cheminRegistre(root, id);
    if (!fs.existsSync(p)) return null;
    return JSON.parse(fs.readFileSync(p, 'utf8'));
  } catch (_) { return null; }
}

function enregistrer(root, etat) {
  const p = cheminRegistre(root, etat.id);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  const tmp = p + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(etat, null, 2), 'utf8');
  fs.renameSync(tmp, p);   // ecriture atomique : un plantage ne laisse pas un demi-fichier
  return p;
}

// --------------------------------------------------------------- plan
const ROLES = {
  'package.json': 'declaration du projet et des scripts',
  'app/layout.jsx': 'cadre commun de toutes les pages',
  'app/page.jsx': 'page d accueil de l application',
  'app/globals.css': 'styles globaux',
  'lib/store.js': 'etat partage de l application',
  'server.js': 'point d entree du serveur HTTP',
  'routes/index.js': 'declaration des routes de l API',
  'pubspec.yaml': 'declaration du projet Flutter',
  'lib/main.dart': 'point d entree de l application Flutter',
  'requirements.txt': 'dependances Python',
  'app/main.py': 'point d entree de l API Python',
  'index.html': 'page unique du site',
  'style.css': 'feuille de style',
  'app.js': 'script de la page',
  'README.md': 'explication du projet',
};

function rang(chemin) {
  const c = String(chemin);
  if (c === 'package.json' || c === 'pubspec.yaml' || c === 'requirements.txt') return 0;
  if (c === 'README.md') return 9;
  if (/^lib\/(store|format|utils|calc)/.test(c) || /^app\/(calc|utils|models?)/.test(c)) return 1;
  if (/^routes\//.test(c)) return 2;
  if (/^app\/main\.py$/.test(c) || c === 'server.js' || c === 'app.js') return 2;
  if (/^app\/layout\.jsx$/.test(c)) return 3;
  if (/^app\/page\.jsx$/.test(c) || /^lib\/main\.dart$/.test(c) || c === 'index.html') return 4;
  if (/(^|\/)(test|tests)\//.test(c) || /_test\.(js|dart|py)$/.test(c) || /\.test\.js$/.test(c)) return 7;
  if (/\.(css)$/.test(c)) return 5;
  return 6;
}

const EXT_PAR_TYPE = { 'nextjs': 'jsx', 'api-node': 'js', 'flutter': 'dart', 'python-fastapi': 'py', 'statique': 'js' };

// Verbes de fonctionnalite -> module. Un cahier de 20 lignes ne doit pas
// produire 20 fichiers : les regles vont dans un module de regles, l affichage
// dans la page, et seules les FONCTIONNALITES nommees ont leur module.
const VERBES = [
  { re: /\b(ajouter|creation|creer|saisir)\b/i, nom: 'produits', role: 'ajout et modification des produits' },
  { re: /\b(supprimer|suppression|retirer)\b/i, nom: 'suppression', role: 'suppression d un produit' },
  { re: /\b(rechercher|recherche|filtrer|filtre)\b/i, nom: 'recherche', role: 'recherche par nom ou reference' },
  { re: /\b(historique|mouvements?|journal)\b/i, nom: 'mouvements', role: 'historique des mouvements de stock' },
  { re: /\b(alert\w*|seuil)\b/i, nom: 'alertes', role: 'alertes de stock bas' },
  { re: /\b(calcul\w*|valeur|marge|total)\b/i, nom: 'calculs', role: 'calculs de valeur et de marge' },
  { re: /\b(test|tests)\b/i, cible: 'tests' },
  { re: /\b(afficher|interface|page|liste)\b/i, cible: 'page' },
];

function classerExigence(ex) {
  for (const v of VERBES) {
    if (!v.re.test(ex.texte)) continue;
    if (v.cible) return { cible: v.cible };
    return { cible: 'module', nom: v.nom, role: v.role };
  }
  return { cible: 'regles' };
}

function cheminModule(type, nom) {
  // Sous lib/ ce sont des MODULES (.js), pas des composants : l extension .jsx
  // n a de sens que pour les pages.
  const ext = (type === 'flux' ? 'dart' : 'js');
  if (type === 'python-fastapi') return 'app/' + nom + '.py';
  if (type === 'flutter') return 'lib/' + nom + '.dart';
  return 'lib/' + nom + '.' + ext;
}

/**
 * Construit le plan. Aucun modele. Chaque exigence du perimetre est rattachee a
 * UN fichier ; les fichiers du squelette viennent d'abord, puis les modules
 * deduits des exigences, tries par dependance.
 */
function planifier(root, analyse, opts) {
  const o = opts || {};
  const type = analyse.type && analyse.type.id;
  if (!type) return { ok: false, erreur: 'type de projet inconnu : repondez a la question de type' };
  const base = squelette.fichiersDuModele(type);
  const fichiers = base.map((c) => ({ chemin: c, role: ROLES[c] || 'fichier du squelette',
    exigences: [], source: 'squelette' }));
  const parChemin = {};
  for (const f of fichiers) parChemin[f.chemin] = f;

  const exigences = analyse.dansPerimetre || [];
  const page = fichiers.find((f) => /(page\.jsx|index\.html|main\.dart|main\.py)$/.test(f.chemin)) || fichiers[0];
  const regles = (() => {
    const c = type === 'python-fastapi' ? 'app/regles.py' : 'lib/regles.js';
    if (parChemin[c]) return parChemin[c];
    const f = { chemin: c, role: 'regles metier du cahier (validation, calculs, seuils)',
      exigences: [], source: 'plan' };
    fichiers.push(f); parChemin[c] = f; return f;
  })();

  for (const ex of exigences) {
    const classe = classerExigence(ex);
    let f = null;
    if (classe.cible === 'tests') {
      const c = type === 'python-fastapi' ? 'tests/test_app.py' : 'test/app.test.js';
      f = parChemin[c] || null;
      if (!f) { f = { chemin: c, role: 'tests executables des modules', exigences: [], source: 'plan' };
        fichiers.push(f); parChemin[c] = f; }
    } else if (classe.cible === 'page') f = page;
    else if (classe.cible === 'regles') f = regles;
    else {
      const c = cheminModule(type, classe.nom);
      f = parChemin[c] || null;
      if (!f) { f = { chemin: c, role: classe.role, exigences: [], source: 'plan' };
        fichiers.push(f); parChemin[c] = f; }
    }
    if (f) f.exigences.push(ex.id);
  }

  const ordonnes = fichiers.slice().sort((a, b) => rang(a.chemin) - rang(b.chemin));
  const couvertes = new Set();
  for (const f of ordonnes) for (const r of f.exigences) couvertes.add(r);
  const plan = {
    ok: true,
    id: o.id || ('chantier-' + Date.now()),
    type: type,
    typeLibelle: analyse.type.libelle || type,
    fichiers: ordonnes,
    exigencesTotal: exigences.length,
    exigencesCouvertes: couvertes.size,
    exigencesHorsPerimetre: (analyse.horsPerimetre || []).length,
    annonce: { fichiers: ordonnes.length, exigences: couvertes.size },
  };
  plan.texte = textePlan(plan);
  return plan;
}

function textePlan(plan) {
  const lignes = [];
  lignes.push('PLAN : ' + plan.typeLibelle + ' - ' + plan.fichiers.length + ' fichiers, '
    + plan.exigencesCouvertes + '/' + plan.exigencesTotal + ' exigences couvertes'
    + (plan.exigencesHorsPerimetre ? ' (' + plan.exigencesHorsPerimetre + ' hors perimetre)' : ''));
  plan.fichiers.forEach((f, i) => {
    lignes.push((i + 1) + '. ' + f.chemin + ' - ' + f.role
      + (f.exigences.length ? ' [' + f.exigences.join(', ') + ']' : ''));
  });
  lignes.push('Repondez LANCER pour demarrer, ou MODIFIER pour changer le plan.');
  return lignes.join('\n');
}

// --------------------------------------------------------------- fiche par fichier
const DESC_MAX_TOKENS = 4;

/**
 * E4-7 : signatures utiles tirees de l INDEX DU PROJET (pas seulement des
 * fichiers deja faits). Repli sur l ancien comportement si l index echoue.
 * -> lignes 'fichier : sym1, sym2' (bornees a 6).
 */
function signaturesIndex(root, opts) {
  const o = opts || {};
  try {
    const idx = symbolIndex.construire(root, {});
    return symbolIndex.signaturesUtiles(idx, { chemin: o.chemin, exigences: o.exigences });
  } catch (_) { return null; }
}

/** Signatures des fichiers voisins deja crees : exports et fonctions. */
function signatures(root, fichiersFaits, sauf) {
  const out = [];
  for (const rel of fichiersFaits) {
    if (rel === sauf) continue;
    let texte = '';
    try { texte = fs.readFileSync(path.join(root, rel), 'utf8'); } catch (_) { continue; }
    const sigs = [];
    const reExport = /module\.exports\s*=\s*\{([^}]*)\}/g;
    let m;
    while ((m = reExport.exec(texte))) {
      const noms = m[1].split(',').map((s) => s.trim().split(':')[0].trim()).filter(Boolean);
      if (noms.length) sigs.push('exports: ' + noms.join(', '));
    }
    const reFn = /^(?:export\s+)?(?:async\s+)?function\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(([^)]*)\)/gm;
    while ((m = reFn.exec(texte))) sigs.push('function ' + m[1] + '(' + m[2] + ')');
    const rePy = /^def\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(([^)]*)\)/gm;
    while ((m = rePy.exec(texte))) sigs.push('def ' + m[1] + '(' + m[2] + ')');
    const rePyClass = /^class\s+([A-Za-z_][A-Za-z0-9_]*)/gm;
    while ((m = rePyClass.exec(texte))) sigs.push('class ' + m[1]);
    const reDart = /^class\s+([A-Za-z_][A-Za-z0-9_]*)/gm;
    while ((m = reDart.exec(texte))) sigs.push('class ' + m[1]);
    const reRoute = /(?:app|routeur)\.(get|post|put|delete)\(\s*['"]([^'"]+)['"]/g;
    while ((m = reRoute.exec(texte))) sigs.push(m[1].toUpperCase() + ' ' + m[2]);
    if (sigs.length) out.push(rel + ' -> ' + sigs.slice(0, 6).join(' ; '));
  }
  return out;
}

/**
 * Fiche courte envoyee au modele pour UN fichier.
 * Contrainte dure : le prompt ne depasse jamais `ratioMax` (defaut 60 %) de la
 * fenetre reelle. Le cahier complet n'est JAMAIS inclus.
 */
function fiche(opts) {
  const o = opts || {};
  const nCtx = Math.max(512, Number(o.nCtx) || 4096);
  const ratioMax = Number(o.ratioMax) || 0.60;
  const exigences = (o.exigences || []).map((e) => '- ' + (e.id || '?') + ' : ' + String(e.texte || e).slice(0, 160));
  const voisins = (o.signatures || []).slice(0, 8);
  const conventions = (o.conventions || []).slice(0, 5);
  const morceaux = [];
  morceaux.push('Tu ecris UN SEUL fichier. Tu reponds UNIQUEMENT par un bloc, sans commentaire autour.');
  morceaux.push('FICHIER : ' + o.chemin);
  morceaux.push('ROLE : ' + String(o.role || '').slice(0, 200));
  if (exigences.length) morceaux.push('EXIGENCES A SATISFAIRE :\n' + exigences.join('\n'));
  if (voisins.length) morceaux.push('SIGNATURES DEJA ECRITES (a reutiliser, ne pas redefinir) :\n' + voisins.join('\n'));
  morceaux.push('CONVENTIONS : ' + conventions.join(' ; '));
  morceaux.push('INTERDIT : creer un autre fichier, inventer des fonctions deja listees, installer quoi que ce soit.');
  let texte = morceaux.join('\n\n');
  // Si la fiche depasse la part autorisee, on coupe les parties les moins
  // utiles (conventions puis voisins) et on le DIT dans la fiche.
  const maxCar = Math.floor(nCtx * ratioMax * DESC_MAX_TOKENS);
  let coupe = false;
  while (texte.length > maxCar && voisins.length > 2) {
    voisins.pop();
    coupe = true;
    texte = [morceaux[0], morceaux[1], morceaux[2]]
      .concat(exigences.length ? [morceaux[3]] : [])
      .concat(voisins.length ? ['SIGNATURES DEJA ECRITES (tronquees) :\n' + voisins.join('\n')] : [])
      .concat([morceaux[morceaux.length - 1]]).join('\n\n');
  }
  const mesure = { caracteres: texte.length, tokensEstimes: Math.ceil(texte.length / DESC_MAX_TOKENS),
    fenetre: nCtx, ratio: Math.round((Math.ceil(texte.length / DESC_MAX_TOKENS) / nCtx) * 1000) / 10, tronquee: coupe };
  return { texte: texte, mesure: mesure, maxCar: maxCar, depasse: texte.length > maxCar };
}

// --------------------------------------------------------------- estimation
/**
 * Estimation du temps restant a partir des vitesses MESUREES.
 * mesures = { lectureTokParSeconde, generationTokParSeconde } (journal E2-3).
 * Sans mesure : { ok:false, raison } - jamais un chiffre invente.
 */
function estimer(fichiersRestants, mesures) {
  const m = mesures || {};
  const lecture = Number(m.lectureTokParSeconde);
  const generation = Number(m.generationTokParSeconde);
  if (!(lecture > 0) || !(generation > 0)) {
    return { ok: false, raison: 'vitesses non mesurees (lancez un tour reel : le journal les donne)',
      fichiers: fichiersRestants };
  }
  // 900 jetons de prompt et 600 jetons generes par fichier : ordres de grandeur
  // FIXES, mais le TEMPS vient des vitesses mesurees.
  const promptTok = 900 * fichiersRestants;
  const genTok = 600 * fichiersRestants;
  const secondes = promptTok / lecture + genTok / generation;
  return {
    ok: true,
    fichiers: fichiersRestants,
    secondes: Math.round(secondes),
    minutes: Math.round((secondes / 60) * 10) / 10,
    base: { lectureTokParSeconde: lecture, generationTokParSeconde: generation,
      promptTokParFichier: 900, generesTokParFichier: 600 },
  };
}

// --------------------------------------------------------------- execution
function maintenant() { return Date.now(); }

/**
 * Execute (ou reprend) le chantier.
 * opts : { root, analyse|cahier(texte), id, valider ('Lancer'|'Modifier'),
 *          chat({messages,temperature,maxTokens}), nCtx, approbation,
 *          stopperApres (entier : simule un plantage apres N fichiers),
 *          enPause() (fonction : true = pause demandee), onEvent, mesures }
 */
async function executer(opts) {
  const o = opts || {};
  const root = o.root;
  if (!root) return { ok: false, erreur: 'racine manquante' };
  if (typeof o.chat !== 'function') return { ok: false, erreur: 'fonction chat requise' };

  // E4-4 : une transaction laissee ouverte par un plantage est restauree AVANT
  // de continuer, sinon on empile du neuf sur un etat a moitie ecrit.
  let reprises = null;
  try {
    reprises = transaction.reprendre(root);
  } catch (e) {
    return { ok: false, erreur: 'reprise de transaction impossible : ' + String((e && e.message) || e) };
  }
  if (reprises.reprises && !reprises.ok) {
    return { ok: false, erreur: 'restauration incomplete apres plantage : ' +
      reprises.details.filter((d) => !d.ok).map((d) => d.id + ' ' + d.detail).join(' | ') };
  }
  if (reprises.reprises && o.onEvent) {
    o.onEvent({ type: 'chantier.reprises', n: reprises.reprises,
      detail: reprises.details.map((d) => d.id + '=' + d.detail).join(' ; ') });
  }

  // 1. analyse + plan (ou reprise depuis le registre)
  let etat = o.id ? charger(root, o.id) : null;
  let analyse;
  let plan;
  if (etat) {
    analyse = etat.analyse;
    plan = etat.plan;
  } else {
    analyse = o.analyse || cahier.analyser(o.cahier || '');
    if (analyse.bloque && !o.typeForce) {
      return { ok: false, bloque: true, ambiguites: analyse.ambiguites, analyse: analyse };
    }
    plan = planifier(root, analyse, { id: o.id });
    if (!plan.ok) return { ok: false, erreur: plan.erreur };
    if (o.valider === 'Modifier') return { ok: true, modifie: true, plan: plan, analyse: analyse };
    if (o.valider && o.valider !== 'Lancer') return { ok: false, erreur: 'validation attendue : Lancer ou Modifier' };
    etat = {
      id: plan.id, cree: new Date().toISOString(), version: 1,
      analyse: analyse, plan: plan,
      fichiers: plan.fichiers.map((f) => ({ chemin: f.chemin, role: f.role, exigences: f.exigences,
        source: f.source, statut: 'a_faire', preuve: '', tentatives: 0, ms: 0 })),
      jalons: [], statut: 'en_cours', actifMs: 0, pauses: 0, tours: 0,
      exigences: (analyse.dansPerimetre || []).map((e) => ({ id: e.id, texte: e.texte, statut: 'a_faire', fichiers: [], preuve: '' }))
        .concat((analyse.horsPerimetre || []).map((e) => ({ id: e.id, texte: e.texte,
          statut: 'hors perimetre', fichiers: [], preuve: e.raison }))),
      journal: [],
    };
    // squelette : ecrit par le moteur, sans modele
    const sq = squelette.creer(root, plan.type, { ecraser: false });
    etat.squelette = sq;
    for (const f of etat.fichiers) {
      if (f.source !== 'squelette') continue;
      if (sq.ecrits.some((e) => e.chemin === f.chemin) || sq.ignores.indexOf(f.chemin) !== -1) {
        f.statut = 'fait';
        f.preuve = 'squelette ecrit par le moteur (0 appel modele)';
        marquerExigences(etat, f);
      }
    }
    const p = enregistrer(root, etat);
    if (o.onEvent) o.onEvent({ type: 'chantier.plan', plan: plan, squelette: sq, registre: p });
  }

  // Une reprise efface l etat d arret precedent : sinon la boucle sortirait
  // immediatement et "continu" ne ferait rien (defaut vu au premier essai).
  if (etat.statut === 'arrete' || etat.statut === 'en_pause' || etat.statut === 'incomplet') {
    etat.statut = 'en_cours';
    enregistrer(root, etat);
  }
  const enPause = typeof o.enPause === 'function' ? o.enPause : () => false;
  let faitsDepuisReprise = 0;
  let interrompu = false;
  let enPauseVu = false;

  for (const f of etat.fichiers) {
    if (f.statut === 'fait') continue;
    if (enPause()) { enPauseVu = true; etat.pauses += 1; break; }
    if (o.stopperApres && faitsDepuisReprise >= o.stopperApres) { interrompu = true; break; }
    if (etat.statut === 'arrete') break;
    const t0 = maintenant();
    f.statut = 'en_cours';
    enregistrer(root, etat);   // point de reprise AVANT le travail
    const exigencesDuFichier = (f.exigences || []).map((id) => (etat.exigences.find((e) => e.id === id) || {}))
      .filter((e) => e.id);
    const fait = etat.fichiers.filter((x) => x.statut === 'fait').map((x) => x.chemin);
    // E4-7 : signatures de TOUT le projet (index lexical), pas seulement des
    // fichiers deja faits ; repli sur l ancien calcul si l index est vide.
    const exigencesTexte = exigencesDuFichier.map((e) => String(e.texte || '')).join(' ');
    const sigsIndex = signaturesIndex(root, { chemin: f.chemin, exigences: exigencesTexte });
    const sigs = (sigsIndex && sigsIndex.length) ? sigsIndex : signatures(root, fait, f.chemin);
    const ficheCourante = fiche({
      chemin: f.chemin, role: f.role, exigences: exigencesDuFichier,
      signatures: sigs, conventions: analyse.conventions || [],
      nCtx: o.nCtx || 4096,
    });
    let okFichier = false;
    let preuve = '';
    let dernierBloc = null;
    let erreurReelle = '';
    for (let essai = 0; essai < 2 && !okFichier; essai++) {   // 2 cycles maximum
      f.tentatives += 1;
      const question = essai === 0
        ? ficheCourante.texte
        : ficheCourante.texte + '\n\nL essai precedent a echoue :\n' + String(erreurReelle).slice(0, 600)
          + '\nCorrige et renvoie UN SEUL bloc pour ' + f.chemin + '.';
      let reponse = null;
      try {
        reponse = await o.chat({ messages: [{ role: 'user', content: question }],
          temperature: 0.1, maxTokens: Math.min(1200, Math.round((o.nCtx || 4096) * 0.3)) });
      } catch (e) {
        erreurReelle = 'appel modele echoue : ' + String((e && e.message) || e).slice(0, 200);
        break;
      }
      etat.tours += 1;
      const texte = String((reponse && reponse.text) || '');
      const parse = guided.parseBlocs(texte);
      if (!parse.ok || !parse.blocs.length) {
        erreurReelle = 'aucun bloc exploitable (' + (parse.reason || 'reponse vide') + ')';
        continue;
      }
      const bloc = parse.blocs[0];
      dernierBloc = bloc;
      // Le modele doit ecrire LE fichier demande : un autre chemin est refuse.
      if (bloc.chemin && bloc.chemin !== f.chemin) {
        erreurReelle = 'bloc pour ' + bloc.chemin + ' alors que la fiche demandait ' + f.chemin;
        continue;
      }
      // E4-4 : le pas est transactionnel (instantane + registre). Un echec
      // remet le fichier a l'octet pres et le dit dans la preuve.
      let txPas = null;
      try { txPas = transaction.debut(root, [f.chemin]); } catch (_) { txPas = null; }
      const app = edit.appliquerBloc(
        bloc.type === 'edition'
          ? Object.assign({}, bloc, { chemin: f.chemin })
          : { type: 'fichier', chemin: f.chemin, contenu: bloc.contenu },
        { root: root, approve: false });
      if (app.statut !== 'applique') {
        let detailTx = '';
        if (txPas) {
          const rr = transaction.restaurer(txPas);
          detailTx = ' (transaction : ' + rr.detail + ')';
        }
        erreurReelle = app.statut + ' : ' + (app.detail || '') + detailTx;
        continue;
      }
      if (txPas) transaction.valider(txPas);
      okFichier = true;
      preuve = app.statut + ' (syntaxe : ' + (app.controle || 'aucun controle annonce') + ')';
    }
    f.ms += maintenant() - t0;
    etat.actifMs += f.ms;
    f.statut = okFichier ? 'fait' : 'echouee';
    f.preuve = okFichier ? preuve : (erreurReelle || 'echec sans raison');
    if (okFichier) marquerExigences(etat, f);
    etat.journal.push({ at: new Date().toISOString(), fichier: f.chemin, statut: f.statut,
      preuve: f.preuve.slice(0, 300), ms: f.ms, essais: f.tentatives });
    enregistrer(root, etat);
    if (o.onEvent) o.onEvent({ type: 'chantier.fichier', fichier: f.chemin, statut: f.statut,
      preuve: f.preuve, n: etat.journal.length, total: etat.fichiers.length });
    faitsDepuisReprise += 1;
  }

  // jalons : build / lint / tests detectes, 2 cycles maximum
  const restants = etat.fichiers.filter((x) => x.statut !== 'fait').length;
  if (!interrompu && !enPauseVu && restants === 0 && o.jalons !== false) {
    const v = await verify.boucle({ root: root, maxCycles: 2, delaiMs: o.delaiMs });
    etat.jalons.push({ at: new Date().toISOString(), verdict: v.verdict, rapport: String(v.rapport || '').slice(0, 600),
      cycles: (v.cycles || []).map((c) => ({ id: c.id, ok: c.ok, ms: c.ms })) });
    enregistrer(root, etat);
    if (o.onEvent) o.onEvent({ type: 'chantier.jalon', verdict: v.verdict, rapport: v.rapport });
  }

  if (interrompu) { etat.statut = 'arrete'; enregistrer(root, etat); }
  else if (enPauseVu) { etat.statut = 'en_pause'; enregistrer(root, etat); }
  else if (restants === 0 && etat.fichiers.every((x) => x.statut === 'fait')) {
    const jalonOk = etat.jalons.length === 0 || etat.jalons.every((j) => j.verdict === 'fait' || j.verdict === 'non_verifiable');
    etat.statut = jalonOk ? 'termine' : 'incomplet';
    enregistrer(root, etat);
  } else { etat.statut = 'incomplet'; enregistrer(root, etat); }

  const rapport = rapportFinal(etat);
  return {
    ok: etat.statut === 'termine',
    id: etat.id, statut: etat.statut, interrompu: interrompu, enPause: enPauseVu,
    plan: plan, etat: etat, rapport: rapport,
    estimation: estimer(etat.fichiers.filter((x) => x.statut !== 'fait').length, o.mesures),
    registre: cheminRegistre(root, etat.id),
  };
}

function marquerExigences(etat, fichier) {
  for (const id of (fichier.exigences || [])) {
    const ex = etat.exigences.find((e) => e.id === id);
    if (!ex) continue;
    if (ex.fichiers.indexOf(fichier.chemin) === -1) ex.fichiers.push(fichier.chemin);
    ex.statut = 'fait';
    ex.preuve = fichier.preuve;
  }
}

/** Reprise "continu" : relit le registre et continue la premiere etape non faite. */
async function reprendre(root, id, opts) {
  const etat = charger(root, id);
  if (!etat) return { ok: false, erreur: 'aucun chantier ' + id + ' sur ce projet' };
  const premiere = etat.fichiers.find((f) => f.statut !== 'fait');
  return executer(Object.assign({}, opts || {}, { root: root, id: id,
    analyse: etat.analyse, _reprise: true, _premiere: premiere ? premiere.chemin : null }));
}

/** Rapport final depuis le REGISTRE. Jamais "termine" si une etape manque. */
function rapportFinal(etat) {
  const lignes = [];
  const faitsFichiers = etat.fichiers.filter((f) => f.statut === 'fait');
  const echoues = etat.fichiers.filter((f) => f.statut === 'echouee');
  const restants = etat.fichiers.filter((f) => f.statut === 'a_faire' || f.statut === 'en_cours');
  lignes.push('RAPPORT DU CHANTIER ' + etat.id + ' (' + etat.plan.typeLibelle + ')');
  lignes.push('Fichiers : ' + faitsFichiers.length + '/' + etat.fichiers.length + ' faits'
    + (echoues.length ? ', ' + echoues.length + ' echoues' : '')
    + (restants.length ? ', ' + restants.length + ' non faits' : ''));
  const jalon = etat.jalons.length ? etat.jalons[etat.jalons.length - 1] : null;
  lignes.push('Verification du projet : ' + (jalon ? jalon.verdict + ' (' + jalon.rapport + ')' : 'aucun jalon lance'));
  lignes.push('');
  lignes.push('EXIGENCES :');
  const parStatut = { fait: 0, partiel: 0, 'non fait': 0, 'hors perimetre': 0 };
  for (const ex of etat.exigences) {
    let statut = ex.statut === 'fait' ? 'fait' : (ex.statut === 'hors perimetre' ? 'hors perimetre' : 'non fait');
    if (statut === 'non fait' && ex.fichiers && ex.fichiers.length) statut = 'partiel';
    parStatut[statut] = (parStatut[statut] || 0) + 1;
    lignes.push('- ' + ex.id + ' [' + statut.toUpperCase() + '] ' + String(ex.texte).slice(0, 110)
      + (ex.preuve ? ' (preuve : ' + String(ex.preuve).slice(0, 80) + ')' : ''));
  }
  lignes.push('');
  lignes.push('BILAN : ' + parStatut.fait + ' faites, ' + (parStatut.partiel || 0) + ' partielles, '
    + parStatut['non fait'] + ' non faites, ' + parStatut['hors perimetre'] + ' hors perimetre.');
  const complet = faitsFichiers.length === etat.fichiers.length
    && parStatut['non fait'] === 0 && parStatut.partiel === 0
    && (!jalon || jalon.verdict === 'fait' || jalon.verdict === 'non_verifiable');
  if (!complet) {
    lignes.push('STATUT : INCOMPLET - le travail n est pas termine (rien n est annonce comme fait sans preuve).');
  } else {
    lignes.push('STATUT : TERMINE (chaque fichier a une preuve, chaque exigence est couverte ou hors perimetre).');
  }
  return { texte: lignes.join('\n'), complet: complet, comptes: parStatut,
    fichiers: { total: etat.fichiers.length, faits: faitsFichiers.length, echoues: echoues.length,
      restants: restants.length },
    jalon: jalon ? jalon.verdict : null };
}

module.exports = { planifier, fiche, signatures, estimer, executer, reprendre,
  rapportFinal, charger, enregistrer, cheminRegistre, textePlan, rang };
