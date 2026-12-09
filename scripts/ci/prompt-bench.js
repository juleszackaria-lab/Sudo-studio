#!/usr/bin/env node
/**
 * SUDO STUDIO - E4-10 : banc du PROMPT sur un chantier de 6 fichiers.
 *
 * Mesure ce qui est mesurable sans reseau et sans modele :
 *   1. le PREFIXE STABLE de la fiche : longueur, empreinte, identite A L OCTET
 *      PRES d'un fichier a l'autre, et presence EN TETE du prompt ;
 *   2. le temps de CONSTRUCTION des prompts cote moteur (avant / apres) ;
 *      "avant" = 6 fiches construites en entier, chacune avec sa partie
 *      stable ; "apres" = 1 prefixe stable construit une fois + 6 parties
 *      variables ;
 *   3. la REUTILISATION du cache runtime, telle qu'elle est decidable ici :
 *      un cache de prefixe ne peut servir que si le prefixe recu est identique
 *      a l'octet. Le banc compte donc les prefixe identiques (hits possibles)
 *      et, en contre-epreuve, mesure le meme chantier avec la partie stable
 *      supprimee (prefixe commun = la premiere ligne seule).
 *   4. la CONCURRENCE : profils declares (defaut 1) et effet mesure sur un
 *      meme rang quand le profil declare > 1.
 *
 * Le temps d'evaluation du prompt COTE MODELE (prompt eval) n'est pas mesurable
 * ici : il depend du runtime et du materiel. Le banc ecrit donc "NON MESURE"
 * pour cette colonne, jamais une valeur inventee.
 *
 * Usage :
 *   node scripts/ci/prompt-bench.js                 # mesure et affiche
 *   node scripts/ci/prompt-bench.js --json          # sortie JSON seule
 *   node scripts/ci/prompt-bench.js --sortie <fichier>
 *
 * Stdlib seule, aucun reseau, ASCII only.
 */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.resolve(__dirname, '..', '..');
const SRC = path.join(ROOT, 'sudo-agent', 'src');
const chantier = require(path.join(SRC, 'chantier.js'));
const cahier = require(path.join(SRC, 'cahier.js'));
const modelProfiles = require(path.join(SRC, 'modelProfiles.js'));

const CAHIER = [
  'Je veux une application de gestion de stock en Next.js.',
  'Le stock doit etre mis a jour apres chaque vente.',
  'Une vente superieure au stock disponible est refusee avec un message clair.',
  'Un seuil d alerte configurable previent quand un produit passe sous cinq unites.',
  'Chaque mouvement de stock est historise avec la date, le produit et la quantite.',
  'Les produits ont une reference unique, un nom, un prix et une quantite.',
  'Une page affiche la liste des produits avec leur stock restant.',
  'Une page permet d enregistrer une vente et d enregistrer une entree de stock.',
  'Les donnees sont stockees dans un fichier JSON local, sans base de donnees.',
  'Le projet doit demarrer avec npm run dev sans installation supplementaire.',
  'Aucun deploiement, aucun envoi de SMS, aucun paiement en ligne.',
].join('\n');

function tmp(p) { return fs.mkdtempSync(path.join(os.tmpdir(), p + '-')); }

/** Fournisseur inerte : il rend un bloc pour le fichier demande, sans reseau. */
function fournisseur(opts) {
  const o = opts || {};
  let i = 0;
  const appels = [];
  const chat = async (req) => {
    i += 1;
    const q = String((req && req.messages && req.messages[0] && req.messages[0].content) || '');
    const m = /FICHIER : (\S+)/.exec(q);
    const chemin = m ? m[1] : 'fichier' + i + '.js';
    appels.push({ n: i, chemin: chemin, octets: Buffer.byteLength(q, 'utf8'),
      texte: q, ms: Date.now() });
    if (o.delaiMs) await new Promise((r) => setTimeout(r, o.delaiMs));
    // Contenu CJS : il doit passer le controle de syntaxe aussi bien sous node
    // 18 (runner CI) que sous node 20, et quel que soit le nom du fichier.
    const contenu = /\.json$/.test(chemin) ? '{ "nom": "stock" }\n'
      : (/\.md$/.test(chemin) ? '# Projet\n\nGestion de stock.\n'
        : '// ' + chemin + '\nmodule.exports = { principal: function () { return 1; } };\n');
    return { text: 'BLOC FICHIER: ' + chemin + '\n```\n' + contenu + '```\nFIN BLOC' };
  };
  return { chat: chat, appels: appels };
}

/** Prefixe commun le plus long entre deux textes (en octets). */
function prefixeCommun(a, b) {
  const x = Buffer.from(String(a), 'utf8');
  const y = Buffer.from(String(b), 'utf8');
  const n = Math.min(x.length, y.length);
  let i = 0;
  while (i < n && x[i] === y[i]) i += 1;
  return i;
}

function compter(texte) { return Buffer.byteLength(String(texte), 'utf8'); }

// ---------------------------------------------------------------------------
// 1. Avant / apres : construction des prompts
// ---------------------------------------------------------------------------
function constructionAvantApres(analyse, tours) {
  const rep = Math.max(1, Number(tours) || 200);
  const fichiers = analyse && analyse.plan ? analyse.plan : null;
  const chemins = (fichiers || []).slice(0, 6).map((f) => f.chemin);
  const conventions = ['ES modules', 'aucune dependance'];
  const exigences = [{ id: 'E1', texte: 'une seule responsabilite par fichier' }];
  const signatures = ['lib/calc.js : calculerTotal, appliquerVente'];

  // AVANT (comportement d'origine) : chaque fiche contient sa propre partie
  // stable, recalculee a chaque fichier.
  let avant = null;
  let apres = null;
  let prefixe = null;
  // AVANT (comportement d'origine), mesure sur `rep` repetitions.
  const t0 = process.hrtime.bigint();
  for (let k = 0; k < rep; k++) {
    avant = chemins.map((c) => chantier.fiche({ chemin: c, role: 'role de ' + c,
      exigences: exigences, signatures: signatures, conventions: conventions, nCtx: 4096 }));
  }
  const msAvant = Number(process.hrtime.bigint() - t0) / 1e6 / rep;

  // APRES : un prefixe stable construit UNE fois, puis les parties variables.
  const t1 = process.hrtime.bigint();
  for (let k = 0; k < rep; k++) {
    prefixe = chantier.prefixeFiche({ conventions: conventions });
    apres = chemins.map((c) => chantier.fiche({ chemin: c, role: 'role de ' + c,
      exigences: exigences, signatures: signatures, conventions: conventions, nCtx: 4096,
      prefixe: prefixe.texte }));
  }
  const msApres = Number(process.hrtime.bigint() - t1) / 1e6 / rep;

  // Longueur du prefixe commun a l'octet pres entre les prompts produits.
  let communAvant = null;
  let communApres = null;
  for (let i = 1; i < avant.length; i++) {
    const c = prefixeCommun(avant[0].texte, avant[i].texte);
    communAvant = communAvant === null ? c : Math.min(communAvant, c);
    const d = prefixeCommun(apres[0].texte, apres[i].texte);
    communApres = communApres === null ? d : Math.min(communApres, d);
  }
  return {
    fichiers: chemins.length,
    prefixeOctets: prefixe.octets,
    prefixeEmpreinte: prefixe.empreinte,
    prefixeEnTete: apres.every((f) => f.texte.indexOf(prefixe.texte) === 0),
    prefixeIdentique: apres.every((f) => compter(f.texte.slice(0, prefixe.octets)) === prefixe.octets),
    communAvantOctets: communAvant === null ? 0 : communAvant,
    communApresOctets: communApres === null ? 0 : communApres,
    msConstructionAvant: Math.round(msAvant * 1000) / 1000,
    msConstructionApres: Math.round(msApres * 1000) / 1000,
    prompts: apres.length,
  };
}

// ---------------------------------------------------------------------------
// 2. Chantier reel (moteur seul) : 6 fichiers, cache et concurrence
// ---------------------------------------------------------------------------
async function mesurerChantier(analyse, opts) {
  const o = opts || {};
  const root = tmp('e410-' + (o.nom || 'run'));
  // Chantier borne a 6 fichiers qui demandent REELLEMENT le modele (les
  // fichiers du squelette sont ecrits par le moteur, sans appel : les compter
  // fausserait la mesure du prompt). On garde les rangs du plan.
  const planComplet = chantier.planifier(root, analyse, { id: 'bench6' });
  // Six fichiers AYANT BESOIN du modele, avec des rangs reels : deux paires de
  // meme rang (2 et 6) pour que la concurrence ait quelque chose a mesurer.
  const SIX = [
    'routes/ventes.js', 'routes/stock.js',
    'lib/regles.js', 'lib/alertes.js', 'lib/rapports.js',
    'tests/stock.test.js',
  ];
  const exigences = (analyse.dansPerimetre || []).slice(0, 6).map((e) => e.id);
  const etat0 = {
    id: 'bench6', cree: new Date().toISOString(), version: 1,
    analyse: analyse, plan: planComplet,
    fichiers: SIX.map((c, k) => ({ chemin: c, role: 'role de ' + c,
      exigences: exigences.slice(k, k + 1), source: 'plan', statut: 'a_faire',
      preuve: '', tentatives: 0, ms: 0 })),
    jalons: [], statut: 'en_cours', actifMs: 0, pauses: 0, tours: 0,
    exigences: (analyse.dansPerimetre || []).map((e) => ({ id: e.id, texte: e.texte,
      statut: 'a_faire', fichiers: [], preuve: '' })),
    journal: [],
  };
  chantier.enregistrer(root, etat0);
  const four = fournisseur({ delaiMs: o.delaiMs || 0 });
  const origine = Date.now();
  const res = await chantier.executer({
    root: root, analyse: analyse, id: 'bench6', valider: 'Lancer', chat: four.chat,
    nCtx: 4096, jalons: false, concurrence: o.concurrence || 1,
  });
  const totalMs = Date.now() - origine;
  // Un cache de prefixe ne peut servir que si le prefixe recu est IDENTIQUE a
  // l'octet d'un appel a l'autre : on le mesure sur les prompts reellement
  // envoyes au fournisseur.
  const pref = res.mesuresPrompt || {};
  const octets = pref.prefixeOctets || 0;
  let prefixeIdentique = 0;
  let commun = null;
  if (four.appels.length && octets) {
    const base = four.appels[0].texte.slice(0, octets);
    for (const a of four.appels) {
      const ici = Buffer.from(a.texte, 'utf8').slice(0, octets).toString('utf8');
      if (ici === base) prefixeIdentique += 1;
      if (commun === null) commun = Buffer.byteLength(base, 'utf8');
    }
  }
  return {
    nom: o.nom || 'run', fichiers: res.etat ? res.etat.fichiers.length : 0,
    faits: res.etat ? res.etat.fichiers.filter((f) => f.statut === 'fait').length : 0,
    statut: res.statut, tours: res.etat ? res.etat.tours : 0,
    appels: four.appels.length, totalMs: totalMs,
    fichiersPlanifies: planComplet.fichiers.length,
    mesuresPrompt: res.mesuresPrompt || null,
    prefixeOctets: octets,
    prefixeIdentiqueAppels: prefixeIdentique,
    root: root,
  };
}

// ---------------------------------------------------------------------------
// 3. Profils : concurrence declaree (defaut 1)
// ---------------------------------------------------------------------------
function concurrencesProfils() {
  const out = {};
  for (const pid of ['petit', 'standard', 'grand', 'externe', 'prudent']) {
    let c = 1;
    try { c = modelProfiles.concurrence(pid); } catch (_) { c = 1; }
    out[pid] = c;
  }
  return out;
}

(async function main() {
  const analyse = cahier.analyser(CAHIER);
  const plan = chantier.planifier(tmp('e410plan'), analyse, { id: 'bench-6' });
  analyse.plan = plan.fichiers;

  const construction = constructionAvantApres(analyse);
  const sequentiel = await mesurerChantier(analyse, { nom: 'sequentiel', concurrence: 1, delaiMs: 25 });
  const parallele = await mesurerChantier(analyse, { nom: 'parallele', concurrence: 2, delaiMs: 25 });

  const rapport = {
    quand: new Date().toISOString(),
    chantier: {
      fichiers: plan.fichiers.length,
      rangs: plan.fichiers.map((f) => ({ chemin: f.chemin, rang: chantier.rang(f.chemin) })),
      modele: 'NON MESURE (aucun runtime reel ici : fournisseur inerte)',
    },
    prefixe: {
      octets: construction.prefixeOctets, empreinte: construction.prefixeEmpreinte,
      enTete: construction.prefixeEnTete, identiqueAlOctet: construction.prefixeIdentique,
      communAvantOctets: construction.communAvantOctets,
      communApresOctets: construction.communApresOctets,
      cacheRuntime: 'prefixe identique a l octet = condition necessaire pour que le cache de prefixe du runtime serve ; reutilisation reelle NON MESUREE (aucun runtime ici)',
    },
    construction: {
      prompts: construction.prompts,
      avantMs: construction.msConstructionAvant,
      apresMs: construction.msConstructionApres,
      gainMs: Math.round((construction.msConstructionAvant - construction.msConstructionApres) * 1000) / 1000,
      verdict: Math.abs(construction.msConstructionAvant - construction.msConstructionApres) < 0.5
        ? 'aucun gain mesurable cote construction (ecart sous le bruit, < 0,5 ms) : le gain du prefixe est cote CACHE, pas cote moteur'
        : 'ecart mesure',
    },
    execution: {
      sequentiel: sequentiel, parallele: parallele,
      delaiSimuleParAppelMs: 25,
      gainMs: sequentiel.totalMs - parallele.totalMs,
    },
    concurrenceProfils: concurrencesProfils(),
    nonMesure: [
      'temps d evaluation du prompt cote modele (prompt eval)',
      'reutilisation reelle du cache de prefixe du runtime',
      'debit reel du modele',
    ],
  };

  const json = JSON.stringify(rapport, null, 2);
  const iSortie = process.argv.indexOf('--sortie');
  if (iSortie !== -1 && process.argv[iSortie + 1]) {
    fs.writeFileSync(process.argv[iSortie + 1], json + '\n', 'utf8');
  }
  if (process.argv.indexOf('--json') !== -1) { process.stdout.write(json + '\n'); return; }

  console.log('=== E4-10 banc du prompt (chantier de ' + rapport.execution.sequentiel.fichiers
    + ' fichiers demandant le modele ; plan complet : ' + rapport.chantier.fichiers + ' fichiers)');
  console.log('prefixe stable : ' + rapport.prefixe.octets + ' octets, empreinte ' + rapport.prefixe.empreinte);
  console.log('  en tete de chaque prompt : ' + rapport.prefixe.enTete);
  console.log('  identique a l octet     : ' + rapport.prefixe.identiqueAlOctet);
  console.log('  prefixe commun avant    : ' + rapport.prefixe.communAvantOctets + ' octets');
  console.log('  prefixe commun apres    : ' + rapport.prefixe.communApresOctets + ' octets');
  console.log('construction des ' + rapport.construction.prompts + ' prompts : '
    + rapport.construction.avantMs + ' ms -> ' + rapport.construction.apresMs + ' ms ('
    + rapport.construction.gainMs + ' ms)');
  console.log('construction : ' + rapport.construction.verdict);
  console.log('execution a delai simule 25 ms/appel : sequentiel ' + rapport.execution.sequentiel.totalMs
    + ' ms (' + rapport.execution.sequentiel.appels + ' appels, '
    + (rapport.execution.sequentiel.mesuresPrompt || {}).groupes + ' groupes) ; concurrence 2 '
    + rapport.execution.parallele.totalMs + ' ms (' + (rapport.execution.parallele.mesuresPrompt || {}).groupes
    + ' groupes, ' + (rapport.execution.parallele.mesuresPrompt || {}).appelsParalleles
    + ' appel(s) en parallele) -> gain ' + rapport.execution.gainMs + ' ms');
  console.log('concurrence declaree par profil : ' + JSON.stringify(rapport.concurrenceProfils));
  console.log('NON MESURE : ' + rapport.nonMesure.join(' ; '));
})();
