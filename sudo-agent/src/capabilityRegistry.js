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
  // ---------------------------------------------------------------------
  // E4-6 : capacites deterministes du PROJET. Le moteur decide (manifeste,
  // formateur installe, cibles du dernier echec) et execute par le chemin
  // normal (approbation, journal, verdict, quotas E4-5). Le champ `tool`
  // designe l'outil REELLEMENT appele : pas de seconde implementation.
  // ---------------------------------------------------------------------
  {
    id: 'run_tests', libelle: 'Lancer les tests du projet',
    tool: 'run_tests',
    phrases: ['lance les tests', 'lancer les tests', 'execute les tests', 'fais tourner les tests',
      'run the tests', 'run tests', 'launch the tests'],
    params: [], handler: 'tool:run_tests', approbation: 'si_destructif', edition: 'toutes',
    resultat: 'commande lue dans le manifeste, code de sortie, passes/echoues, cibles en echec',
  },
  {
    id: 'rerun_failed_test', libelle: 'Relancer le dernier test echoue',
    tool: 'rerun_failed_test',
    phrases: ['relance le dernier test echoue', 'relance le test echoue', 'relance les tests echoues',
      'rerun the failed test', 're-run the last failing test', 'run the failed test again'],
    params: [], handler: 'tool:rerun_failed_test', approbation: 'si_destructif', edition: 'toutes',
    resultat: 'cibles du dernier echec (registre local) ; refuse si non determinables',
  },
  {
    id: 'format_project', libelle: 'Formater le projet',
    tool: 'format_project',
    phrases: ['formate le projet', 'formatte le projet', 'formater le projet', 'format the project',
      'run the formatter', 'prettier the project'],
    params: [{ nom: 'apply', obligatoire: false }], handler: 'tool:format_project',
    approbation: 'si_destructif', edition: 'toutes',
    resultat: 'formateur DEJA installe seulement (prettier du projet, dart format, black, gofmt) ; ' +
      'sans formateur : refus explicite, aucune installation',
  },
  {
    id: 'git_status', libelle: 'Etat git du projet',
    tool: 'git_status',
    phrases: ['git statut', 'git status', 'etat git', 'ou en est git', 'what is the git status'],
    params: [], handler: 'tool:git_status', approbation: 'aucune', edition: 'toutes',
    resultat: 'sortie porcelain de git status (lecture)',
  },
  {
    id: 'git_diff', libelle: 'Diff git du projet',
    tool: 'git_diff',
    phrases: ['git diff', 'diff git', 'montre le diff git', 'show the git diff'],
    params: [{ nom: 'fichier', obligatoire: false }], handler: 'tool:git_diff',
    approbation: 'aucune', edition: 'toutes',
    resultat: 'git diff --stat (lecture), fichier optionnel',
  },
  {
    id: 'git_branch', libelle: 'Branche git courante',
    tool: 'git_branch',
    phrases: ['git branche', 'git branch', 'quelle branche', 'branche courante', 'current git branch'],
    params: [], handler: 'tool:git_branch', approbation: 'aucune', edition: 'toutes',
    resultat: 'nom de la branche courante (lecture)',
  },
  {
    id: 'git_commit', libelle: 'Commit git des fichiers suivis',
    tool: 'git_commit',
    phrases: ['git commit', 'commit le projet', 'commit les modifications', 'commit my changes'],
    params: [{ nom: 'message', obligatoire: true }], handler: 'tool:git_commit',
    approbation: 'toujours', edition: 'toutes',
    resultat: 'git add -u puis git commit -m (ECRITURE SOUS APPROBATION) ; sans message : question',
  },
  {
    id: 'search_replace', libelle: 'Chercher et remplacer dans le projet',
    tool: 'search_replace',
    phrases: ['cherche et remplace', 'chercher remplacer', 'remplace dans le projet',
      'search and replace', 'replace in the project'],
    params: [{ nom: 'motif', obligatoire: true }, { nom: 'remplacement', obligatoire: true }],
    handler: 'tool:search_replace', approbation: 'toujours', edition: 'toutes',
    resultat: 'APERCU complet (fichiers, occurrences, extraits) avant toute ecriture ; ' +
      'ecriture en transaction tout-ou-rien verifiee par hash',
  },
  {
    id: 'dep_add', libelle: 'Ajouter une dependance au manifeste',
    tool: 'dep_add',
    phrases: ['ajoute la dependance <paquet>', 'ajouter la dependance <paquet>',
      'add the dependency <package>', 'add dependency <package>'],
    params: [{ nom: 'paquet', obligatoire: true }, { nom: 'version', obligatoire: false }],
    handler: 'tool:dep_add', approbation: 'toujours', edition: 'toutes',
    resultat: 'manifeste modifie (package.json, pubspec.yaml, requirements.txt), AUCUNE ' +
      'installation, aucun acces reseau ; sans nom : question',
  },
  {
    id: 'rename_symbol', libelle: 'Renommer un symbole dans tout le projet',
    tool: 'rename_symbol',
    phrases: ['renomme le symbole <ancien> en <nouveau>', 'renommer le symbole <ancien> en <nouveau>',
      'renomme <ancien> en <nouveau> dans tout le projet',
      'rename symbol <old> to <new>', 'rename <old> to <new> across the project'],
    params: [{ nom: 'de', obligatoire: true }, { nom: 'vers', obligatoire: true }],
    handler: 'tool:rename_symbol', approbation: 'toujours', edition: 'toutes',
    resultat: 'APERCU complet (fichiers, occurrences, declarations) avant toute ecriture ; ' +
      'ecriture en transaction tout-ou-rien verifiee par hash ; collision de nom = refus',
  },
  {
    id: 'dep_remove', libelle: 'Retirer une dependance du manifeste',
    tool: 'dep_remove',
    phrases: ['retire la dependance <paquet>', 'enleve la dependance <paquet>',
      'remove the dependency <package>', 'remove dependency <package>'],
    params: [{ nom: 'paquet', obligatoire: true }], handler: 'tool:dep_remove',
    approbation: 'toujours', edition: 'toutes',
    resultat: 'manifeste modifie, AUCUNE installation ; dependance absente : refus explicite',
  },
];


// ---------------------------------------------------------------------------
// E1-2 : les FONCTIONS DU LOGICIEL, appelees par le MOTEUR (pont de plateforme).
// Aucune de ces capacites n'appelle le modele : le pont lit l'etat reel et rend
// un resume francais deterministe. L'edition est respectee par platform.run
// (une fonction hors edition repond "non incluse dans votre edition").
//
// domain/tool : nom du domaine et outils de plateforme (voir platform.js).
// lecture seulement sauf mention ; les actions qui MODIFIENT (AutoFix,
// generation DevOps, correction) passent par l'approbation existante.
const PLATFORM = [
  {
    id: 'project_analysis', libelle: 'Analyser le projet (structure, langages, tests, CI)',
    domain: 'analysis', tool: 'project_analysis_run', read: 'project_analysis_read',
    mots: ['analyse', 'reanalyse', 'reanalyser', 'reanalyze', 'analysis', 'etat du projet',
      'structure du projet', 'cartographie', 'project analysis', 'analyse du projet'],
    phrases: ['analyse le projet', 'etat du projet', 'structure',
      'analyse the project', 'project status'],
    params: [], feature: null, approbation: 'aucune', edition: 'toutes',
    resultat: 'fichiers, dossiers, lignes, langages, tests, CI, README et points a ameliorer ' +
      '(faits lus sur le disque)',
  },
  {
    id: 'doctor', libelle: 'System Doctor (diagnostic de la machine et des outils)',
    domain: 'doctor', tool: 'doctor_run', read: 'doctor_read',
    mots: ['diagnostic', 'doctor', 'sante', 'sante du systeme', 'system doctor',
      'ce qui manque', 'qu est ce qui manque', 'what is missing'],
    phrases: ['lance le system doctor', 'qu est-ce qui manque', 'diagnostic',
      'run the system doctor', 'what is missing'],
    params: [], feature: 'doctor', approbation: 'aucune', edition: 'toutes',
    resultat: 'score, liste des verifications, composants manquants et correctif propose ' +
      '(AutoFix : installation JAMAIS automatique, approbation explicite exigee)',
  },
  {
    id: 'devops', libelle: 'DevOps du projet (pipelines CI, Dockerfile, compose)',
    domain: 'devops', tool: 'devops_read', read: 'devops_read',
    mots: ['devops', 'pipeline', 'pipelines', 'ci/cd', 'cicd', 'github actions',
      'dockerfile', 'docker', 'compose', 'integration continue'],
    phrases: ['montre le pipeline CI', 'pipeline', 'dockerfile', 'show the CI pipeline'],
    params: [], feature: 'devops', approbation: 'aucune', edition: 'toutes',
    resultat: 'fichiers de pipeline trouves, taille, nombre d etapes, erreurs de syntaxe YAML',
  },
  // D1 : DevOps REEL. Ces capacites ne passent pas par le modele : elles
  // demandent un PLAN au backend (commande exacte, ports, volumes) et le
  // montrent. L'execution reste un clic d'approbation dans le panneau DevOps
  // (section "Execution") : le moteur ne lance rien dans le dos de
  // l'utilisateur. approbation: 'toujours' decrit cette etape obligatoire.
  {
    id: 'docker_build', libelle: 'Construire l image Docker du projet',
    domain: 'devops', tool: 'docker_build', read: 'docker_build',
    mots: ['construis l image', 'construire l image', 'build docker', 'docker build',
      'image docker', 'construis l image docker'],
    phrases: ['construis l image docker', 'build the docker image', 'docker build'],
    params: [{ nom: 'tag', obligatoire: false }],
    feature: 'devops', approbation: 'toujours', edition: 'toutes',
    resultat: 'plan affiche (commande exacte, fichier Dockerfile) ; la construction demarre ' +
      'apres approbation dans le panneau DevOps, et le journal du run y reste consultable',
  },
  {
    id: 'docker_compose_up', libelle: 'Lancer docker compose',
    domain: 'devops', tool: 'docker_compose_up', read: 'docker_compose_up',
    mots: ['lance docker compose', 'docker compose up', 'demarre compose', 'compose up'],
    phrases: ['lance docker compose', 'docker compose up', 'start docker compose'],
    params: [{ nom: 'fichier', obligatoire: false }],
    feature: 'devops', approbation: 'toujours', edition: 'toutes',
    resultat: 'plan affiche (fichier compose, services) ; execution apres approbation',
  },
  {
    id: 'docker_stop', libelle: 'Arreter les conteneurs',
    domain: 'devops', tool: 'docker_stop', read: 'docker_stop',
    mots: ['arrete les conteneurs', 'arreter les conteneurs', 'stop docker', 'arrete le conteneur'],
    phrases: ['arrete les conteneurs', 'stop the containers', 'docker stop'],
    params: [{ nom: 'conteneur', obligatoire: true }],
    feature: 'devops', approbation: 'toujours', edition: 'toutes',
    resultat: 'plan affiche (conteneur vise) ; arret apres approbation, resultat dans le panneau',
  },
  {
    id: 'docker_logs', libelle: 'Journaux d un conteneur Docker',
    domain: 'devops', tool: 'docker_logs', read: 'docker_logs',
    mots: ['logs du conteneur', 'journaux du conteneur', 'docker logs', 'logs des conteneurs'],
    phrases: ['montre les logs du conteneur <conteneur>', 'docker logs <container>'],
    params: [{ nom: 'conteneur', obligatoire: true }, { nom: 'lignes', obligatoire: false }],
    feature: 'devops', approbation: 'aucune', edition: 'toutes',
    resultat: 'dernieres lignes reelles du conteneur (secrets masques), lues sur la machine',
  },
  {
    id: 'deploy_run', libelle: 'Deployer sur une cible declaree',
    domain: 'devops', tool: 'deploy_run', read: 'deploy_run',
    mots: ['deploie sur', 'deployer sur', 'deploiement', 'deploy to'],
    phrases: ['deploie sur <cible>', 'deploy to <target>'],
    params: [{ nom: 'cible', obligatoire: true }],
    feature: 'devops', approbation: 'toujours', edition: 'toutes',
    resultat: 'plan affiche (cible, commande, controle de sante, retour arriere) ; refus si ' +
      'net_policy.json ne contient pas deployAllowed:true ; approbation a usage unique exigee',
  },
  {
    id: 'deploy_rollback', libelle: 'Annuler le deploiement (retour arriere)',
    domain: 'devops', tool: 'deploy_rollback', read: 'deploy_rollback',
    mots: ['annule le deploiement', 'retour arriere', 'rollback', 'revenir en arriere'],
    phrases: ['annule le deploiement', 'rollback the deployment'],
    params: [{ nom: 'cible', obligatoire: true }],
    feature: 'devops', approbation: 'toujours', edition: 'toutes',
    resultat: 'plan de retour arriere affiche ; execution apres approbation, resultat journalise',
  },
  {
    id: 'environment', libelle: 'Environnement de developpement (SDK, outils, versions)',
    domain: 'environment', tool: 'environment_read', read: 'environment_read',
    mots: ['environnement', 'environment', 'sdk', 'versions', 'outils installes',
      'prerequis', 'toolchain'],
    phrases: ['quel est mon environnement', 'mon environnement', 'outils installes', 'versions',
      'what is my environment'],
    params: [], feature: 'environment', approbation: 'aucune', edition: 'toutes',
    resultat: 'versions detectees, outils presents et absents (lecture reelle)',
  },
  {
    id: 'logs', libelle: 'Journaux (erreurs recentes, avertissements)',
    domain: 'logs', tool: 'logs_read', read: 'logs_read',
    mots: ['logs', 'log', 'journaux', 'journal', 'erreurs', 'erreur', 'erreurs recentes',
      'incidents', 'plantages', 'traces', 'trace', 'avertissements'],
    phrases: ['montre les erreurs recentes', 'logs', 'journaux', 'show recent errors'],
    params: [{ nom: 'niveau', obligatoire: false }, { nom: 'lignes', obligatoire: false }],
    feature: null, approbation: 'aucune', edition: 'toutes',
    resultat: 'lignes ERROR/WARN des journaux agent, runtime et backend (secrets masques)',
  },
  {
    id: 'license', libelle: 'Licence et edition (fonctions incluses)',
    domain: 'license', tool: 'license_status', read: 'license_status',
    mots: ['licence', 'license', 'edition', 'abonnement', 'formule'],
    phrases: ['quelle licence', 'mon edition', 'licence', 'which license'],
    params: [], feature: null, approbation: 'aucune', edition: 'toutes',
    resultat: 'edition lue sur le backend, fonctions incluses, etat de la verification',
  },
  {
    id: 'extensions', libelle: 'Extensions actives (MCP, skills, commandes, agents)',
    domain: 'extensions', tool: 'extensions_list', read: 'extensions_list',
    mots: ['extensions', 'extension', 'mcp', 'skills', 'skill', 'greffons', 'plugins',
      'commandes', 'agents configures'],
    phrases: ['extensions actives', 'mcp', 'skills', 'show extensions'],
    params: [], feature: null, approbation: 'aucune', edition: 'toutes',
    resultat: 'inventaire local des MCP, skills, commandes et agents (aucun appel modele)',
  },
  {
    id: 'runtime', libelle: 'Runtime (modele charge, memoire, serveur local)',
    domain: 'runtime', tool: 'runtime_status', read: 'runtime_status',
    mots: ['runtime', 'moteur', 'moteur local', 'modele local', 'local model', 'modele charge',
      'ram', 'memoire', 'serveur local', 'backend'],
    phrases: ['modele charge', 'montre le runtime', 'ram', 'which model is loaded'],
    params: [], feature: null, approbation: 'aucune', edition: 'toutes',
    resultat: 'joignabilite du runtime local, modele charge, etat du superviseur',
  },
  {
    id: 'admin', libelle: 'Gestion centralisee en lecture (utilisateurs, politiques)',
    domain: 'admin', tool: 'admin_read', read: 'admin_read',
    mots: ['utilisateurs', 'users', 'politiques', 'policies', 'equipe', 'membres'],
    phrases: ['montre les utilisateurs', 'les politiques', 'utilisateurs',
      'show users', 'policies'],
    params: [], feature: 'admin', approbation: 'aucune', edition: 'business',
    resultat: 'utilisateurs et politiques lus sur le backend ; hors edition : ' +
      '"non incluse dans votre edition"',
  },
  {
    id: 'audit', libelle: 'Audit de securite (secrets, dependances) et correctifs proposes',
    domain: 'security', tool: 'security_audit_run', read: 'security_audit_read',
    mots: ['audit', 'securite', 'security', 'failles', 'vulnerabilites'],
    phrases: ['audit de securite', 'analyse les failles', 'security audit'],
    params: [], feature: 'security', approbation: 'aucune', edition: 'toutes',
    resultat: 'score, secrets et dependances vulnerables, correctifs deterministes proposes ' +
      'avec diff et approbation',
  },
];

const BY_ID = new Map(CAPABILITIES.concat(PLATFORM).map((c) => [c.id, c]));

function get(id) {
  return BY_ID.get(String(id || '')) || null;
}

function ids() {
  return CAPABILITIES.concat(PLATFORM).map((c) => c.id);
}

function platform() {
  return PLATFORM.slice();
}

/** Domaines du pont de plateforme, derives du registre (source unique). */
function platformDomains() {
  return PLATFORM.map((c) => ({ name: c.domain, words: c.mots.slice(),
    read: c.read || c.tool, run: c.tool }));
}

/** Texte de " que sais-tu faire ? ", genere depuis le registre. */
// E3-2 : les extensions REELLEMENT branchees entrent dans la reponse a
// "que sais-tu faire ?". Les outils MCP y sont enregistres DYNAMIQUEMENT
// (un outil qui vient d'un serveur n'est pas ecrit en dur dans le registre).
function extensionsSection(ext) {
  if (!ext) return [];
  const lignes = [];
  const mcp = Array.isArray(ext.mcp) ? ext.mcp.filter((m) => m && m.enabled) : [];
  for (const m of mcp) {
    const outils = Array.isArray(m.tools) ? m.tools : [];
    const noms = outils.slice(0, 8).map((t) => (typeof t === 'string' ? t : (t && t.name) || '')).filter(Boolean);
    lignes.push('- MCP ' + m.name + (m.distant ? ' (distant)' : ' (local)') + ' : ' +
      (outils.length ? outils.length + ' outil(s) - ' + noms.join(', ') : 'outils inconnus (pas encore branche)'));
  }
  const skills = Array.isArray(ext.skills) ? ext.skills.filter((s) => s && s.active) : [];
  for (const s of skills) {
    lignes.push('- Skill ' + s.name + ' : ' + String(s.description || 'sans description').slice(0, 110));
  }
  if (!lignes.length) return [];
  return ['', 'Extensions actives (appelees a la demande, sans JSON : le moteur propose des choix numerotes) :']
    .concat(lignes);
}

function helpText(opts) {
  opts = opts || {};
  let ext = opts.extensions || null;
  if (!ext && (opts.home || opts.root)) {
    try { ext = require('./extensions').inventory(opts.home, opts.root); } catch (_) { ext = null; }
  }
  const extLignes = extensionsSection(ext);
  const apprOf = (c) => (c.approbation === 'aucune' ? ''
    : (c.approbation === 'si_destructif' ? ' (approbation demandee avant d agir)'
      : ' (confirmation exigee)'));
  const lignes = CAPABILITIES.filter((c) => c.id !== 'help').map((c, i) =>
    (i + 1) + '. ' + c.libelle + apprOf(c) + ' - ex. : "' + c.phrases[0] + '"');
  const plat = PLATFORM.map((c, i) =>
    (lignes.length + i + 1) + '. ' + c.libelle +
      (c.edition && c.edition !== 'toutes' ? ' (edition ' + c.edition + ')' : '') +
      ' - ex. : "' + c.phrases[0] + '"');
  return ['Je peux faire ces operations sans modele (le moteur decide, le modele redige) :']
    .concat(lignes)
    .concat(['', 'Fonctions du logiciel (resultat lu, jamais invente) :'])
    .concat(plat)
    .concat(extLignes)
    .concat(['', 'Tout le reste (explication, code, redaction) passe par le modele, ' +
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

module.exports = { CAPABILITIES, PLATFORM, get, ids, platform, platformDomains, helpText,
  extensionsSection, matchTargetless };
