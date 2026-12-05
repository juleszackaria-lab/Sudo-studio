'use strict';
/**
 * E1-1 : REGISTRE DES CAPACITES du moteur.
 *
 * Regle du produit : " le moteur decide, le modele redige ". Une demande qu'une
 * capacite declaree sait traiter ne passe JAMAIS par le modele.
 *
 * Chaque capacite est declaree UNE SEULE FOIS ici :
 *   - id            identifiant stable (utilise par le journal)
 *   - libelle       libelle francais affiche a l'utilisateur
 *   - phrases       phrases reconnues, FR et EN (le moteur ne devine pas)
 *   - params        parametres attendus (et lesquels sont obligatoires)
 *   - handler       nom de la fonction appelee (voir p70/fast.js)
 *   - approbation   'aucune' | 'toujours' | 'si_protege' | 'si_destructif'
 *   - resultat      forme de la reponse (ce que l'utilisateur voit)
 *   - edition       edition minimale requise ('toutes' ici)
 *
 * " que sais-tu faire ? " est GENERE depuis ce registre : il ne peut pas
 * deriver de ce que le moteur fait vraiment.
 *
 * ASCII only.
 */

const CAPABILITIES = [
  {
    id: 'read', libelle: 'Lire un fichier du projet',
    phrases: ['lis <fichier>', 'lire <fichier>', 'affiche <fichier>', 'montre <fichier>',
      'read <file>', 'show <file>', 'cat <file>'],
    params: [{ nom: 'fichier', obligatoire: true }],
    handler: 'doRead', approbation: 'aucune', edition: 'toutes',
    resultat: 'contenu du fichier (borne), chemin relatif et nombre de lignes',
  },
  {
    id: 'list', libelle: 'Lister un dossier du projet',
    phrases: ['liste', 'liste <dossier>', 'lister <dossier>', 'arborescence',
      'list', 'ls', 'ls <dir>'],
    params: [{ nom: 'dossier', obligatoire: false }],
    handler: 'doList', approbation: 'aucune', edition: 'toutes',
    resultat: 'entrees du dossier (dossiers suffixes par /), nombre total',
  },
  {
    id: 'create_file', libelle: 'Creer un fichier',
    phrases: ['cree le fichier <nom>', 'cree <nom>', 'create <name>', 'nouveau fichier <nom>'],
    params: [{ nom: 'nom', obligatoire: true }, { nom: 'contenu', obligatoire: false }],
    handler: 'doCreateFile', approbation: 'aucune', edition: 'toutes',
    resultat: 'chemin cree + verification sur le disque',
  },
  {
    id: 'create_dir', libelle: 'Creer un dossier',
    phrases: ['cree le dossier <nom>', 'cree un dossier <nom>', 'mkdir <nom>',
      'create folder <name>'],
    params: [{ nom: 'nom', obligatoire: true }],
    handler: 'doCreateDir', approbation: 'aucune', edition: 'toutes',
    resultat: 'chemin cree + verification sur le disque',
  },
  {
    id: 'rename', libelle: 'Renommer un fichier ou un dossier',
    phrases: ['renomme <a> en <b>', 'rename <a> to <b>'],
    params: [{ nom: 'source', obligatoire: true }, { nom: 'destination', obligatoire: true }],
    handler: 'doMove', approbation: 'aucune', edition: 'toutes',
    resultat: 'ancien et nouveau chemin, verification sur le disque',
  },
  {
    id: 'move', libelle: 'Deplacer un fichier ou un dossier',
    phrases: ['deplace <a> vers <b>', 'move <a> to <b>'],
    params: [{ nom: 'source', obligatoire: true }, { nom: 'destination', obligatoire: true }],
    handler: 'doMove', approbation: 'aucune', edition: 'toutes',
    resultat: 'ancien et nouveau chemin, verification sur le disque',
  },
  {
    id: 'copy', libelle: 'Copier un fichier ou un dossier',
    phrases: ['copie <a> vers <b>', 'copy <a> to <b>'],
    params: [{ nom: 'source', obligatoire: true }, { nom: 'destination', obligatoire: true }],
    handler: 'doCopy', approbation: 'aucune', edition: 'toutes',
    resultat: 'source conservee, destination verifiee sur le disque',
  },
  {
    id: 'delete', libelle: 'Supprimer un fichier ou un dossier (recursif)',
    phrases: ['supprime <cible>', 'supprimer <cible>', 'efface <cible>', 'enleve <cible>',
      'retire <cible>', 'delete <target>', 'remove <target>', 'rm <target>'],
    params: [{ nom: 'cible', obligatoire: true }],
    handler: 'doDelete', approbation: 'si_destructif', edition: 'toutes',
    resultat: 'plan avant (chemin, type, nombre de fichiers, taille), puis suppression ' +
      'verifiee sur le disque et point de retour restaurable',
  },
  {
    id: 'undo', libelle: 'Annuler le run (restaurer ce qui a ete supprime)',
    phrases: ['annule le run', 'annuler le run', 'annule la suppression', 'restaure',
      'undo', 'undo run'],
    params: [],
    handler: 'doUndo', approbation: 'aucune', edition: 'toutes',
    resultat: 'liste des cibles restaurees, verifiee sur le disque',
  },
  {
    id: 'resume', libelle: 'Reprendre le dernier run interrompu',
    phrases: ['reprends', 'reprends le run', 'continue', 'resume', 'resume run'],
    params: [],
    handler: 'doResume', approbation: 'aucune', edition: 'toutes',
    resultat: 'etat du run precedent et prochaine etape proposee',
  },
  {
    id: 'help', libelle: 'Dire ce que le moteur sait faire',
    phrases: ['que sais-tu faire', 'que sais tu faire', 'quelles sont tes capacites',
      'aide', 'capacites', 'what can you do', 'help'],
    params: [],
    handler: 'doHelp', approbation: 'aucune', edition: 'toutes',
    resultat: 'liste francaise generee depuis ce registre',
  },
];

const BY_ID = new Map(CAPABILITIES.map((c) => [c.id, c]));

function get(id) {
  return BY_ID.get(String(id || '')) || null;
}

function ids() {
  return CAPABILITIES.map((c) => c.id);
}

/** Texte de " que sais-tu faire ? ", genere depuis le registre. */
function helpText(opts) {
  opts = opts || {};
  const lignes = CAPABILITIES.filter((c) => c.id !== 'help').map((c, i) => {
    const appr = c.approbation === 'aucune' ? ''
      : (c.approbation === 'si_destructif' ? ' (approbation demandee avant d agir)'
        : ' (confirmation exigee)');
    return (i + 1) + '. ' + c.libelle + appr + ' - ex. : "' + c.phrases[0] + '"';
  });
  return ['Je peux faire ces operations sans modele (le moteur decide, le modele redige) :']
    .concat(lignes)
    .concat(['', 'Tout le reste (analyse, audit, explication, code) passe par le modele, ' +
      'et le moteur verifie ensuite sur le disque.']).join('\n');
}

/**
 * Capacite non liee a une cible (help, undo, resume) reconnue dans une phrase.
 * Les operations a cible (lire, supprimer...) sont analysees par p70/intent.
 */
function matchTargetless(text) {
  // E1-1 : une commande a barre oblique (/resume, /aide) appartient aux
  // commandes de l'extension : le chemin rapide ne doit pas la capturer.
  if (/^\s*\//.test(String(text || ''))) return null;
  const t = String(text || '').toLowerCase()
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!t) return null;
  const has = (re) => re.test(t);
  if (has(/^(aide|help)$/) || has(/\bque sais tu faire\b|\bquelles sont tes capacites\b|\bwhat can you do\b/)) return 'help';
  if (has(/\bannule (le|ce) run\b|\bannuler (le|ce) run\b|\bannule la suppression\b|\bundo\b/) ||
      has(/\brestaure (le|ce) (run|fichier|dossier)\b|\brestaure ce qui a ete supprime\b/)) return 'undo';
  // " resume ce projet " est une QUESTION (elle part au modele) : seule la
  // reprise du RUN est sans cible. Exige donc le verbe seul ou suivi de run/tour/pause.
  if (has(/^(reprends|continue)$/) ||
      has(/^(reprends|continue|resume)\s+(le |la |ce |cette )?(run|tour|travail|tache|pause|session)\b/)) return 'resume';
  return null;
}

module.exports = { CAPABILITIES, get, ids, helpText, matchTargetless };
