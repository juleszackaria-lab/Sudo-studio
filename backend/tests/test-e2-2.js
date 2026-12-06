#!/usr/bin/env node
/**
 * E2-2 : suite PURE (aucun modele reel, aucun reseau sortant).
 *
 * Elle prouve :
 *   1. PROTOCOLE GUIDE : choix numerotes, champ, blocs (fichier entier,
 *      ANCIEN/NOUVEAU), et la REPARATION du format de secours qui rendait
 *      "files=0 chars=13" ;
 *   2. EDITION FIABLE : exact unique, ambigu refuse, approche avec approbation,
 *      controle de syntaxe avant ecriture, retour arriere automatique ;
 *   3. BOUCLE DE VERIFICATION : commande detectee, execution reelle (npm test
 *      sur un projet jetable), erreur reelle tronquee, DEUX cycles au maximum,
 *      verdict honnete (fait / partiel / non fait / non verifiable) ;
 *   4. AIDE AU MODELE : schemas courts (mesure avant/apres), prefixe stable
 *      (empreinte), recherche lexicale locale, carte compacte, temperature ;
 *   5. UN TOUR GUIDE de bout en bout avec un faux modele : blocs appliques,
 *      verification, reparation au 2e tour, DUREES mesurees.
 *
 * ASCII only.
 */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const REPO = path.join(__dirname, '..', '..');
const SRC = path.join(REPO, 'sudo-agent', 'src');

let pass = 0;
const fails = [];
function check(nom, ok, detail) {
  if (ok) { pass += 1; console.log('ok - ' + nom); return; }
  fails.push(nom + (detail ? ' :: ' + detail : ''));
  console.log('FAIL - ' + nom + (detail ? ' :: ' + detail : ''));
}

const guided = require(path.join(SRC, 'guided.js'));
const edit = require(path.join(SRC, 'editReliable.js'));
const verify = require(path.join(SRC, 'verifyLoop.js'));
const aide = require(path.join(SRC, 'aide.js'));
const { guidedTurn } = require(path.join(SRC, 'guidedTurn.js'));
const recovery = require(path.join(SRC, 'recovery.js'));

function tmp(prefix) { return fs.mkdtempSync(path.join(os.tmpdir(), prefix || 'e2-2-')); }
function ecrire(root, rel, txt) {
  const p = path.join(root, rel);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, txt, 'utf8');
  return p;
}
function lire(root, rel) { return fs.readFileSync(path.join(root, rel), 'utf8'); }

function projetNpm(opts) {
  const o = opts || {};
  const root = tmp('e2-2-npm-');
  ecrire(root, 'package.json', JSON.stringify({
    name: 'projet-e2', version: '1.0.0', private: true,
    scripts: {
      test: o.testReussit
        ? 'node -e "process.exit(0)"'
        : 'node -e "console.error(\'ECHEC: 2 tests sur 3\'); process.exit(1)"',
    },
  }, null, 2) + '\n');
  ecrire(root, 'src/app.js', 'const couleur = "#ff0000";\nmodule.exports = couleur;\n');
  ecrire(root, 'src/couleur.css', ':root { --accent: #ff0000; }\n');
  return root;
}

(async () => {
  // ============================================ 1. protocole guide : choix
  const options = ['lire un fichier', 'creer un fichier', 'modifier un fichier'];
  const q = guided.askChoice('Quelle action ?', options);
  check('1a la question a choix est courte et numerotee',
    /1\) lire un fichier/.test(q) && /3\) modifier un fichier/.test(q) && /NUMERO/.test(q), q.slice(0, 120));
  check('1b "2" choisit la deuxieme option', guided.parseChoice('2', options).index === 2);
  check('1c "(3)" et "option 2" sont compris',
    guided.parseChoice('(3)', options).index === 3 && guided.parseChoice('option 2', options).index === 2);
  check('1d "la deuxieme" (mot-nombre) est compris', guided.parseChoice('la deuxieme', options).index === 2);
  check('1e "modifier un fichier" (libelle unique) est compris',
    guided.parseChoice('modifier un fichier', options).index === 3);
  const hors = guided.parseChoice('42', options);
  check('1f un numero hors bornes ne choisit RIEN (aucun defaut silencieux)',
    hors.ok === false && /hors bornes/.test(hors.raison), JSON.stringify(hors));

  // ============================================ 1 bis : champ
  const pf = guided.parseField('CHAMP: chemin\nsrc/app.js', 'chemin');
  check('1g un champ etiquette est lu', pf.ok && pf.valeur === 'src/app.js', JSON.stringify(pf));
  check('1h une valeur seule est acceptee',
    guided.parseField('src/main.ts', 'chemin').valeur === 'src/main.ts');
  check('1i une phrase longue n est PAS prise pour un chemin',
    guided.parseField('Je ne peux pas faire cela. Voulez-vous autre chose ?', 'chemin').ok === false);

  // ============================================ 1 ter : blocs
  const repFichier = ['```js', 'BLOC FICHIER: src/nouveau.js', 'module.exports = 1;', 'FIN BLOC', '```'].join('\n');
  const bf = guided.parseBlocs(repFichier);
  check('1j un BLOC FICHIER entoure de markdown est lu',
    bf.ok && bf.blocs.length === 1 && bf.blocs[0].chemin === 'src/nouveau.js' &&
    bf.blocs[0].contenu === 'module.exports = 1;\n', JSON.stringify(bf).slice(0, 200));

  const repEdition = [
    'BLOC EDITION: src/app.js',
    'ANCIEN:',
    'const couleur = "#ff0000";',
    'NOUVEAU:',
    'const couleur = "#1f6feb";',
    'FIN BLOC',
  ].join('\n');
  const be = guided.parseBlocs(repEdition);
  check('1k une paire ANCIEN/NOUVEAU est lue',
    be.ok && be.blocs[0].type === 'edition' && be.blocs[0].ancien === 'const couleur = "#ff0000";' &&
    be.blocs[0].nouveau === 'const couleur = "#1f6feb";', JSON.stringify(be.blocs[0] || {}));

  const legacy = guided.parseBlocs('FICHIER: src/legacy.js\nmodule.exports = 2;\nFIN FICHIER');
  check('1l le format historique "FICHIER:" est REPARE (plus de files=0)',
    legacy.ok && legacy.format === 'legacy' && legacy.blocs[0].chemin === 'src/legacy.js',
    JSON.stringify(legacy).slice(0, 160));
  check('1m les blocs historiques de recovery.js restent acceptes (compatibilite)',
    recovery.parseFileBlocks('FICHIER: a.js\nx\nFIN FICHIER').files.length === 1);

  const evasif = guided.parseBlocs('Je ne peux pas faire');   // 19 caracteres
  check('1n une reponse sans bloc est refusee AVEC sa raison (regression files=0 chars=13)',
    evasif.ok === false && /aucun bloc exploitable/.test(evasif.reason), evasif.reason);
  check('1o le bavardage est reconnu comme tel', guided.estBavardage('Je ne peux pas faire') === true);
  check('1p "AUCUN BLOC" est un refus explicite, pas un succes trompeur',
    guided.parseBlocs('AUCUN BLOC').ok === true && guided.parseBlocs('AUCUN BLOC').blocs.length === 0);
  const traverse = guided.parseBlocs('BLOC FICHIER: ../../etc/passwd\nx\nFIN BLOC');
  check('1q un chemin qui remonte est refuse',
    traverse.ok === false && /remontee/.test(JSON.stringify(traverse)), JSON.stringify(traverse.refused));

  // ============================================ 2. edition fiable
  const root = projetNpm({ testReussit: true });
  const exact = edit.appliquerBloc({ type: 'edition', chemin: 'src/app.js',
    ancien: 'const couleur = "#ff0000";', nouveau: 'const couleur = "#1f6feb";' }, { root: root });
  check('2a remplacement exact applique et VERIFIE sur le disque',
    exact.statut === 'applique' && lire(root, 'src/app.js').indexOf('#1f6feb') !== -1,
    JSON.stringify(exact).slice(0, 160));
  check('2b le diff marque est fourni', /- const couleur = "#ff0000";/.test(String(exact.diff)));

  ecrire(root, 'src/dup.js', 'const A = 1;\nconst B = 2;\nconst A = 1;\n');
  const ambigu = edit.appliquerBloc({ type: 'edition', chemin: 'src/dup.js',
    ancien: 'const A = 1;', nouveau: 'const A = 9;' }, { root: root });
  check('2c deux occurrences = AMBIGU, rien n est ecrit',
    ambigu.statut === 'introuvable' && /2 fois/.test(ambigu.detail) &&
    lire(root, 'src/dup.js').indexOf('const A = 9;') === -1, ambigu.detail);

  // Bloc recopie SANS l indentation du fichier : ce n est pas un passage exact.
  ecrire(root, 'src/indente.js', 'function f() {\n    const a = 1;\n    return a;\n}\n');
  const approche = edit.appliquerBloc({ type: 'edition', chemin: 'src/indente.js',
    ancien: 'const a = 1;\nreturn a;', nouveau: 'const a = 2;\nreturn a;' }, { root: root });
  check('2d correspondance approchee -> approbation exigee, RIEN d ecrit',
    approche.statut === 'approbation_requise' && lire(root, 'src/indente.js').indexOf('const a = 2;') === -1,
    approche.detail);
  check('2d- le diff de la correspondance approchee est marque',
    /- \s*const a = 1;/.test(String(approche.diff)) && /\+\s*const a = 2;/.test(String(approche.diff)),
    String(approche.diff || '').replace(/\n/g, ' | ').slice(0, 120));
  const approcheOk = edit.appliquerBloc({ type: 'edition', chemin: 'src/indente.js',
    ancien: 'const a = 1;\nreturn a;', nouveau: 'const a = 2;\nreturn a;' }, { root: root, approve: true });
  check('2e apres approbation, l edition approchee est appliquee',
    approcheOk.statut === 'applique' && lire(root, 'src/indente.js').indexOf('const a = 2;') !== -1,
    approcheOk.detail);

  ecrire(root, 'data/config.json', '{\n  "a": 1\n}\n');
  const casse = edit.appliquerBloc({ type: 'fichier', chemin: 'data/config.json',
    contenu: '{ "a": 1, }' }, { root: root, verifierSyntaxe: true });
  check('2f JSON invalide -> ECHEC DE SYNTAXE, fichier inchange (retour arriere)',
    casse.statut === 'echec_syntaxe' && lire(root, 'data/config.json') === '{\n  "a": 1\n}\n',
    JSON.stringify(casse).slice(0, 160));
  const bonJson = edit.appliquerBloc({ type: 'fichier', chemin: 'data/config.json',
    contenu: '{\n  "a": 2\n}\n' }, { root: root });
  check('2g JSON valide -> ecrit', bonJson.statut === 'applique');
  const jsCasse = edit.appliquerBloc({ type: 'fichier', chemin: 'src/casse.js',
    contenu: 'function f( {\n  return 1;\n' }, { root: root });
  check('2h erreur de syntaxe JS attrapee par node --check',
    jsCasse.statut === 'echec_syntaxe' && /node --check/.test(jsCasse.detail) &&
    !fs.existsSync(path.join(root, 'src/casse.js')), jsCasse.detail);
  const dehors = edit.appliquerBloc({ type: 'fichier', chemin: '../evade.txt', contenu: 'x\n' }, { root: root });
  check('2i chemin hors projet refuse', dehors.statut === 'refuse', dehors.detail);

  // ============================================ 3. boucle de verification
  const det = verify.detecterCommandes(root);
  check('3a la commande du projet est detectee (npm test)', det.ok && det.commandes[0].id === 'npm-test',
    JSON.stringify(det.commandes.map((c) => c.id)));
  const vOk = verify.verifier({ root: root });
  check('3b la verification est REELLEMENT executee et passe', vOk.ok === true, JSON.stringify(vOk).slice(0, 160));

  const rootKo = projetNpm({ testReussit: false });
  const vKo = verify.verifier({ root: rootKo });
  check('3c un echec reel est remonte, tronque, avec l erreur du projet',
    vKo.ok === false && /ECHEC: 2 tests sur 3/.test(vKo.sortie) && vKo.code !== 0, JSON.stringify(vKo).slice(0, 200));
  const boucleSans = await verify.boucle({ root: rootKo });
  check('3d sans reparation, verdict honnete "non_fait"', boucleSans.verdict === 'non_fait', boucleSans.rapport);
  let appels = 0;
  const boucleAvec = await verify.boucle({
    root: rootKo, maxCycles: 2,
    reparer: async () => {
      appels += 1;
      ecrire(rootKo, 'package.json', JSON.stringify({ name: 'p', scripts: { test: 'node -e "process.exit(0)"' } }));
      return { corrige: true, detail: 'script de test repare' };
    },
  });
  check('3e une reparation suivie d une reussite donne "fait" en 2 cycles',
    boucleAvec.verdict === 'fait' && boucleAvec.cycles.length === 2 && appels === 1,
    JSON.stringify(boucleAvec.cycles.map((c) => c.ok)));
  const vide = tmp('e2-2-vide-');
  const vVide = verify.verifier({ root: vide });
  check('3f projet sans commande -> "non_verifiable", pas un echec invente',
    vVide.code === 'aucune_commande' && vVide.absent === true);

  // ============================================ 4. aide au modele (mesures)
  const schemas = [];
  for (const nom of ['read', 'list', 'grep', 'write', 'edit', 'append', 'delete', 'rename',
    'mkdir', 'bash', 'reply', 'done']) {
    schemas.push({ type: 'function', function: { name: nom,
      description: 'Outil ' + nom + ' : description longue et detaillee pour le modele, avec des precisions '
        + 'qui ne servent pas a un petit modele et qui coutent des tokens a chaque tour.',
      parameters: { type: 'object', properties: { file: { type: 'string' }, content: { type: 'string' } },
        required: ['file'] } } });
  }
  const courts = aide.schemasCourts(schemas);
  console.log('   schemas : avant ' + courts.avant.caracteres + ' car / ' + courts.avant.tokensEstimes +
    ' tokens estimes ; apres ' + courts.apres.caracteres + ' car / ' + courts.apres.tokensEstimes +
    ' tokens estimes (gain ' + courts.gain.pourcent + '%)');
  check('4a les schemas courts reduisent fortement le prompt', courts.gain.pourcent >= 50, courts.gain.pourcent + '%');
  check('4b le gain est mesure en caracteres ET en tokens estimes',
    courts.gain.caracteres > 0 && courts.gain.tokensEstimes > 0);

  // 4a-bis : la MESURE avec les vrais schemas du produit (pas un jeu invente).
  let vrais = require(path.join(SRC, 'tools.js')).toOpenAISchema();
  if (vrais && vrais[0] && Array.isArray(vrais[0])) vrais = [].concat.apply([], vrais);
  const reel = aide.schemasCourts(vrais, { max: 12 });
  console.log('   schemas reels du produit (12 outils) : avant ' + reel.avant.caracteres + ' car / ' +
    reel.avant.tokensEstimes + ' tokens estimes ; apres ' + reel.apres.caracteres + ' car / ' +
    reel.apres.tokensEstimes + ' tokens estimes (gain ' + reel.gain.pourcent + '%)');
  check('4a-bis les schemas courts gagnent au moins 60 pour cent sur les VRAIS outils',
    reel.nombre >= 8 && reel.gain.pourcent >= 60, reel.nombre + ' outils, ' + reel.gain.pourcent + '%');
  const nomsCourts = reel.schemas.map((x) => x.name);
  check('4a-ter aucun outil n est compte deux fois dans les schemas courts',
    new Set(nomsCourts).size === nomsCourts.length, nomsCourts.join(','));

  const p1 = aide.prefixeStable({ systeme: 'sys', carte: 'carte', exemples: 'ex', consigne: 'c' });
  const p2 = aide.prefixeStable({ systeme: 'sys', carte: 'carte', exemples: 'ex', consigne: 'c' });
  const p3 = aide.prefixeStable({ systeme: 'sys', carte: 'carte2', exemples: 'ex', consigne: 'c' });
  check('4c le prefixe stable a la meme empreinte d un tour a l autre (cache de prefixe)',
    p1.empreinte === p2.empreinte && p1.empreinte !== p3.empreinte, p1.empreinte + ' vs ' + p3.empreinte);
  check('4d l ordre du prefixe est fixe : systeme, carte, exemples, consigne',
    p1.ordre.join(',') === 'systeme,carte,exemples,consigne', p1.ordre.join(','));

  const rProjet = projetNpm({ testReussit: true });
  ecrire(rProjet, 'src/panneau/Theme.js', 'export const accent = "#ff0000";\n');
  ecrire(rProjet, 'docs/notes.md', 'Notes diverses sur le projet.\n');
  const index = aide.indexLexical(rProjet);
  const trouves = aide.rechercher(index, 'changer la couleur accent du theme', 3);
  check('4e la recherche locale place un fichier PERTINENT en tete et ecarte le hors-sujet',
    trouves.length >= 2 && /couleur\.css|Theme\.js/.test(trouves[0].chemin) &&
    !trouves.some((t) => /notes\.md/.test(t.chemin)), JSON.stringify(trouves.map((t) => t.chemin)));
  check('4f l index ignore node_modules et .git',
    !(index.fichiers || []).some((f) => /node_modules|\.git\//.test(f.chemin)));
  const carte = aide.carteProjet(rProjet);
  console.log('   carte du projet (' + carte.mesure.caracteres + ' car / ' +
    carte.mesure.tokensEstimes + ' tokens estimes) :\n' + carte.texte.split('\n').map((l) => '     ' + l).join('\n'));
  check('4g la carte du projet reste compacte (moins de 400 caracteres)',
    carte.mesure.caracteres < 400, String(carte.mesure.caracteres));
  check('4h temperature basse pour les profils petit et standard',
    aide.temperature('petit') === 0.1 && aide.temperature('standard') === 0.1);

  // ============================================ 5. un tour guide complet
  const root3 = projetNpm({ testReussit: true });
  const reponses = [
    'BLOC EDITION: src/app.js\nANCIEN:\nconst couleur = "#ff0000";\nNOUVEAU:\nconst couleur = "#1f6feb";\nFIN BLOC',
  ];
  let i = 0;
  const chatFaux = async () => {
    const t = reponses[Math.min(i, reponses.length - 1)];
    i += 1;
    await new Promise((r) => setTimeout(r, 30));   // latence simulee, mesuree
    return { text: t, usage: { prompt_tokens: 120, completion_tokens: 40 } };
  };
  const tour = await guidedTurn({ chat: chatFaux, task: 'change la couleur du fond en bleu', root: root3,
    mode: 'edition', profilId: 'standard', verifier: true });
  console.log('   tour guide : ' + JSON.stringify(tour.mesure));
  check('5a le tour guide applique le bloc et change le fichier',
    tour.application.ecrits === 1 && lire(root3, 'src/app.js').indexOf('#1f6feb') !== -1, tour.bilan.texte);
  check('5b la verification du projet passe -> verdict "fait"',
    tour.verification && tour.verification.verdict === 'fait' && tour.bilan.verdict === 'fait',
    JSON.stringify(tour.verification && tour.verification.verdict));
  check('5c les mesures sont rendues : tokens estimes du prompt, empreinte, duree du 1er tour',
    tour.mesure.prompt.tokensEstimes > 0 && /^[0-9a-f]{12}$/.test(tour.mesure.prefixe) &&
    tour.mesure.dureePremierTourMs >= 20, JSON.stringify(tour.mesure).slice(0, 200));

  // 5d : un modele qui bavarde -> refus explicite (regression files=0 chars=13)
  const tourBavard = await guidedTurn({ chat: async () => ({ text: 'Je ne peux pas faire' }),
    task: 'cree un fichier', root: root3, mode: 'fichier', profilId: 'petit' });
  check('5d un modele qui bavarde ne fait rien et le DIT',
    tourBavard.bilan.verdict === 'non_fait' && /aucun bloc/i.test(tourBavard.bilan.texte),
    tourBavard.bilan.texte.slice(0, 120));

  // 5e : deuxieme tour apres un echec de verification (reparation)
  const root4 = projetNpm({ testReussit: false });
  const rep2 = [
    'BLOC FICHIER: package.json\n{"name":"p","scripts":{"test":"node -e \\"process.exit(1)\\""}}\nFIN BLOC',
    'BLOC FICHIER: package.json\n{"name":"p","scripts":{"test":"node -e \\"process.exit(0)\\""}}\nFIN BLOC',
  ];
  let j = 0;
  const tourRepare = await guidedTurn({
    chat: async () => { const t = rep2[Math.min(j, 1)]; j += 1; await new Promise((r) => setTimeout(r, 30));
      return { text: t }; },
    task: 'repare le script de test', root: root4, mode: 'fichier', profilId: 'petit', maxCycles: 2,
  });
  console.log('   reparation : duree 1er tour ' + tourRepare.mesure.dureePremierTourMs +
    ' ms, duree 2e tour ' + tourRepare.mesure.dureeSecondTourMs + ' ms, cycles=' +
    ((tourRepare.verification && tourRepare.verification.cycles.length) || 0));
  check('5e apres un echec, un 2e tour repare et la verification passe',
    tourRepare.verification && tourRepare.verification.verdict === 'fait' &&
    tourRepare.mesure.dureeSecondTourMs >= 20, JSON.stringify(tourRepare.verification && tourRepare.verification.verdict));
  check('5f jamais plus de 2 cycles de verification',
    !tourRepare.verification || tourRepare.verification.cycles.length <= 2);

  console.log('');
  console.log('E2-2 : ' + pass + ' checks passed, ' + fails.length + ' failed');
  if (fails.length) { for (const f of fails) console.log('  FAIL ' + f); process.exit(1); }
})().catch((e) => { console.error('ECHEC : ' + ((e && e.stack) || e)); process.exit(1); });
