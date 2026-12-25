'use strict';
/**
 * E4-6 : ROUTAGE DETERMINISTE DES CAPACITES DU PROJET.
 *
 * Le moteur reconnait une demande (FR ou EN) et l'EXECUTE par l'outil reel,
 * donc par le chemin normal : approbation de l'operateur, journal, verdict,
 * quotas de session (E4-5), sandbox L1. Aucun appel modele, aucune supposition.
 *
 * Regles :
 *   - les lectures git (statut, diff, branche) s'executent directement ;
 *   - tout ce qui ECRIT (tests, relance, formatage, commit, chercher-remplacer,
 *     dependances) passe par l'approbation du moteur (pauseForApproval) ;
 *   - une demande incomplete (commit sans message, remplacement sans motif,
 *     dependance sans nom) rend une QUESTION, jamais une supposition ;
 *   - si la demande ressemble a une operation de fichier ou a une question,
 *     on ne s'en empare pas : le reste du moteur (ou le modele) la traite.
 *
 * ASCII only, stdlib pure, aucun reseau.
 */

const registry = require('./capabilityRegistry');

// --------------------------------------------------------------- utilitaires

function fold(s) {
  return String(s || '').toLowerCase()
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[\u2019']/g, ' ')
    .replace(/\s+/g, ' ').trim();
}

/** Une demande avec un chemin, une barre oblique ou un point d'interrogation
 *  final n'est pas une commande de capacite : on ne la capture pas. */
function disqualifie(t) {
  if (!t) return true;
  if (/^[\/]/.test(t)) return true;                       // commande de l'extension
  if (/[\\/]/.test(t)) return true;                       // un chemin est present
  if (/\?$/.test(String(t))) return true;                 // question
  if (/^(comment|pourquoi|explique|why|how|what is|qu est ce)/.test(t)) return true;
  return false;
}

const VERBES_RUN = '(lance|lancez|lancer|execute|executer|executez|fais tourner|fait tourner|' +
  'run|launch|start)';
const VERBES_FORMAT = '(formate|formatez|formatte|formatter|formater|format)';

/** Extrait un message de commit : "commit ... message <m>" ou guillemets. */
function messageCommit(brut) {
  const q = /"([^"]{3,200})"/.exec(brut);
  if (q) return q[1].trim();
  const m = /\b(?:message|msg)\s*:?\s*(.{3,200})$/i.exec(brut);
  if (m) return m[1].trim();
  return '';
}

/** Extrait "X par Y" / "X with Y" / "X -> Y" pour un chercher-remplacer. */
function motifRemplacement(brut) {
  const paires = [
    /\bremplace(?:r|z)?\s+(.+?)\s+par\s+(.+)$/i,
    /\breplace\s+(.+?)\s+(?:with|by)\s+(.+)$/i,
    /\bcherche(?:r|z)?\s+(.+?)\s+et\s+remplace(?:r|z)?\s+(?:le|la|les)?\s*(?:par|avec)\s+(.+)$/i,
    /\bsearch\s+(.+?)\s+and\s+replace\s+(?:it\s+)?(?:with|by)\s+(.+)$/i,
  ];
  for (const re of paires) {
    const m = re.exec(brut);
    if (!m) continue;
    const net = (x) => String(x).trim()
      .replace(/\s+(dans|in)\s+(le|la|les|tout\s+le|the)\s+(projet|project|code)\s*$/i, '')
      .replace(/^["'`]|["'`]$/g, '').trim();
    return { motif: net(m[1]), remplacement: net(m[2]) };
  }
  return null;
}

/** Extrait un nom de paquet : "ajoute la dependance lodash@4" -> lodash@4. */
function nomPaquet(brut) {
  const m = /\b(?:dependance|dependency|paquet|package|module|librairie|library)\s+(?:npm\s+|de\s+|du\s+)?([@a-zA-Z0-9][a-zA-Z0-9._\/-]*(?:@[a-zA-Z0-9.^~*-]+)?)/i
    .exec(brut);
  if (!m) return '';
  const nom = m[1].trim();
  if (/^(dans|du|de|au|the|this|le|la|les|projet|project)$/i.test(nom)) return '';
  return nom;
}

function question(texte, intention) {
  return { handled: true, status: 'EN_ATTENTE', intention: intention || 'capacite_projet',
    question: true, text: texte, needsEngineApproval: false };
}

// ------------------------------------------------------------------- routage

/**
 * Reconnait la demande SANS modele.
 * -> { handled:false } si ce n'est pas une capacite du projet ;
 *    { handled:true, status, text, ... } sinon.
 */
function reconnaitre(prompt) {
  const brut = String(prompt || '').trim();
  const t = fold(brut);
  if (disqualifie(t)) return { handled: false };

  // 1. relancer le dernier echec (avant "lancer les tests")
  if (/\b(relance|relancer|relancez|rerun|re run|run again|retry)\b/.test(t) &&
      /\b(test|tests|echec|echoue|echoues|failed|failing|failure)\b/.test(t)) {
    return { handled: true, tool: 'rerun_failed_test', args: {}, ecrit: true, intention: 'rerun_failed_test' };
  }

  // 2. lancer les tests
  if (new RegExp('\\b' + VERBES_RUN + '\\b').test(t) && /\b(tests?|suite|test suite)\b/.test(t) &&
      !/\b(ecris|ecrire|write|genere|generate|cree|create|corrige|fix)\b/.test(t)) {
    return { handled: true, tool: 'run_tests', args: {}, ecrit: true, intention: 'run_tests' };
  }

  // 3. formater le projet
  if (new RegExp('\\b' + VERBES_FORMAT + '\\b').test(t) &&
      /\b(projet|project|code|sources?|fichiers?|files?)\b/.test(t)) {
    return { handled: true, tool: 'format_project', args: {}, ecrit: true, intention: 'format_project' };
  }

  // 4. git
  if (/\bgit\b/.test(t)) {
    if (/\bcommit\b|\bcommite\b|\bcommitter\b/.test(t)) {
      const msg = messageCommit(brut);
      if (!msg) {
        return question('Message de commit ? (je ne devine pas le message : ' +
          'ex. "git commit message corrige les tests")', 'git_commit');
      }
      return { handled: true, tool: 'git_commit', args: { message: msg }, ecrit: true, intention: 'git_commit' };
    }
    if (/\bdiff\b|\bdiffs\b/.test(t)) return { handled: true, tool: 'git_diff', args: {}, ecrit: false, intention: 'git_diff' };
    if (/\bbranch\b|\bbranche\b/.test(t)) return { handled: true, tool: 'git_branch', args: {}, ecrit: false, intention: 'git_branch' };
    if (/\bstatus\b|\bstatut\b|\betat\b/.test(t)) return { handled: true, tool: 'git_status', args: {}, ecrit: false, intention: 'git_status' };
    return { handled: false };
  }

  // 4bis. renommer un symbole dans tout le projet (E4-7)
  if (/\brenomme|renommer|renommez|rename\b/.test(t) && !/\b(fichier|file|dossier|folder)\b/.test(t)) {
    const paires = [/\brenomme(?:r|z)?\s+(?:le\s+)?(?:symbole\s+)?([A-Za-z_$][\w$]*)\s+en\s+([A-Za-z_$][\w$]*)/i,
      /\brename\s+(?:the\s+)?(?:symbol\s+)?([A-Za-z_$][\w$]*)\s+(?:to|into|as)\s+([A-Za-z_$][\w$]*)/i];
    for (const re of paires) {
      const m = re.exec(brut);
      if (m) return { handled: true, tool: 'rename_symbol',
        args: { de: m[1], vers: m[2], apply: true }, ecrit: true, intention: 'rename_symbol' };
    }
    return question('Renommer quel symbole, et en quoi ? (ex. "renomme calcTotal en somme")',
      'rename_symbol');
  }

  // 5. chercher-remplacer
  if (/\b(remplace|remplacer|remplacez|replace|cherche|chercher|search)\b/.test(t) &&
      /\b(remplace|remplacer|remplacez|replace)\b/.test(t)) {
    const p = motifRemplacement(brut);
    if (!p || !p.motif || !p.remplacement) {
      return question('Que faut-il remplacer, et par quoi ? (ex. "cherche et remplace foo par bar")',
        'search_replace');
    }
    return { handled: true, tool: 'search_replace',
      args: { motif: p.motif, remplacement: p.remplacement, apply: true },
      ecrit: true, intention: 'search_replace' };
  }

  // 6. dependances
  // R24 : "module" a ete RETIRE de cette liste. En francais courant, "ajoute un
  // module de calcul au projet" demande du CODE, pas une dependance npm : la
  // regle detournait la demande vers dep_add, qui reclamait ensuite un nom de
  // paquet. Les vraies demandes de dependance disent dependance/dependency/
  // paquet/package/librairie (cf. test-e4-6, qui les verifie toutes).
  if (/\b(ajoute|ajouter|ajoutez|add|installe|installer)\b/.test(t) &&
      /\b(dependance|dependency|paquet|package|librairie)\b/.test(t)) {
    if (/\b(installe|installer|install|npm i|yarn|pip install)\b/.test(t) && !/\bmanifeste\b/.test(t)) {
      return question('Ajouter au manifeste ne lance aucune installation. Voulez-vous seulement ' +
        'modifier le manifeste (aucun reseau) ?', 'dep_add');
    }
    const nom = nomPaquet(brut);
    if (!nom) return question('Quelle dependance ajouter ? (nom du paquet, version si necessaire)',
      'dep_add');
    return { handled: true, tool: 'dep_add', args: { paquet: nom }, ecrit: true, intention: 'dep_add' };
  }
  if (/\b(retire|retirer|retirez|enleve|enlever|supprime|remove)\b/.test(t) &&
      /\b(dependance|dependency|paquet|package)\b/.test(t)) {
    const nom = nomPaquet(brut);
    if (!nom) return question('Quelle dependance retirer ? (nom du paquet)', 'dep_remove');
    return { handled: true, tool: 'dep_remove', args: { paquet: nom }, ecrit: true, intention: 'dep_remove' };
  }

  return { handled: false };
}

/** Le registre declare-t-il cette capacite ? (source unique, pas de doublon) */
function declaree(tool) {
  return (registry.CAPABILITIES || []).some((c) => c.tool === tool);
}

function resumeSortie(out, max) {
  const s = String(out || '');
  return s.length > (max || 1500) ? s.slice(0, max || 1500) + '\n[...]' : s;
}

/**
 * Point d'entree du moteur.
 * executer(tool, args) -> resultat de l'outil (executeTool), donc chemin normal.
 */
async function tenter(opts) {
  const o = opts || {};
  const re = reconnaitre(o.prompt);
  if (!re.handled) return { handled: false };
  if (!declaree(re.tool)) {
    return { handled: false, why: 'capacite non declaree au registre : ' + re.tool };
  }
  if (re.question) return Object.assign({}, re, { status: 'EN_ATTENTE' });
  if (typeof o.executer !== 'function') {
    return { handled: true, status: 'PARTIEL', intention: re.intention,
      text: 'Capacite reconnue (' + re.intention + ') mais aucun executeur disponible : rien n a ete fait.' };
  }

  // Ecriture : l'approbation du moteur est exigee AVANT execution.
  if (re.ecrit && o.approve !== true) {
    return {
      handled: true, status: 'EN_ATTENTE', intention: re.intention,
      text: 'Je peux le faire : ' + re.intention + ' (' + JSON.stringify(re.args) + '). ' +
        'Cette action modifie le projet : confirmez pour lancer.',
      needsEngineApproval: true,
      request: { id: 'cap2-' + Date.now() + '-' + Math.floor(Math.random() * 1000),
        tool: re.tool, summary: 'E4-6 : ' + re.intention + ' - ' + JSON.stringify(re.args).slice(0, 120),
        pattern: { kind: 'capacite', text: re.intention } },
      hold: { cap2: true, tool: re.tool, args: re.args, intention: re.intention },
    };
  }

  const r = await o.executer(re.tool, re.args);
  return resultat(re, r);
}

/** Apres approbation : execute, puis rend un resultat HONNETE. */
async function executerApprouve(hold, opts) {
  const o = opts || {};
  if (!hold || !hold.cap2) return { status: 'PARTIEL', text: 'transaction de capacite inconnue.' };
  if (typeof o.executer !== 'function') return { status: 'PARTIEL', text: 'aucun executeur disponible.' };
  const r = await o.executer(hold.tool, hold.args || {});
  const re = { tool: hold.tool, args: hold.args || {}, intention: hold.intention || hold.tool };
  const res = resultat(re, r);
  return { status: res.status, text: res.text, facts: r && r.data && r.data.modifies
    ? { modified: r.data.modifies } : null, tool: hold.tool, raw: r };
}

/** Traduit un resultat d'outil en statut + texte (jamais de faux succes). */
function resultat(re, r) {
  const res = r || {};
  const ok = res.status === 'done' || res.ok === true;
  const code = res.code || (ok ? 'ok' : 'error');
  const sortie = resumeSortie((res.data && res.data.sortie) || res.output ||
    (res.summary || res.reason || ''));
  if (res.status === 'need-approval') {
    return { handled: true, status: 'EN_ATTENTE', intention: re.intention, needsEngineApproval: true,
      request: res.request, hold: { cap2: true, tool: re.tool, args: re.args, intention: re.intention },
      text: (res.reason || 'approbation requise') };
  }
  if (!ok) {
    const ambigu = code === 'ambiguous' || code === 'not_determinable' || code === 'no_command' ||
      code === 'no_formatter' || code === 'no_git';
    return { handled: true, intention: re.intention,
      status: ambigu ? 'EN_ATTENTE' : 'ECHEC', toolCall: { tool: re.tool, ok: false, code: code },
      text: (res.reason || res.error || code) + (sortie ? '\n' + sortie : '') };
  }
  return { handled: true, status: 'TERMINE', intention: re.intention,
    toolCall: { tool: re.tool, ok: true, code: 'ok' },
    facts: (res.data && res.data.modifies) ? { modified: res.data.modifies } : null,
    text: (res.summary || 'fait.') + (sortie && sortie !== res.summary ? '\n' + sortie : '') };
}

module.exports = { tenter, executerApprouve, reconnaitre, declaree, fold, motifRemplacement,
  nomPaquet, messageCommit, question };
