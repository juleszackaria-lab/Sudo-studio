// R23-5 : table de correspondance des codes internes vers du FRANCAIS.
// Regle : AUCUN code interne n'arrive a l'ecran. p70_fast, await_choice,
// max_iters, runtime_offline... sont des noms de code, pas des mots
// d'utilisateur. Le panneau (webview) n'a pas require : il embarque la meme
// table, generee depuis celle-ci (voir AgentPanel.js, section LIBELLES).
// ASCII only.

const CODES = {
  // -- issues du tour -------------------------------------------------------
  p70_fast: 'operation faite sans modele',
  p70_abandonne: 'tour abandonne pendant l attente d approbation',
  p70_approuve_execute: 'operation approuvee et executee',
  p70_approuve_partiel: 'operation approuvee, executee en partie',
  p70_approval_requise: 'une approbation est necessaire',
  await_choice: 'en attente de votre choix',
  need_approval: 'une autorisation est necessaire pour continuer',
  approval_denied: 'refus de l operateur',
  denied: 'refuse par vous',
  plan_mode: 'refuse : session en mode plan (lecture seule)',
  max_iters: 'arrete : nombre maximum d etapes atteint',
  loop: 'arrete : memes appels repetes sans resultat',
  edit_without_effect: 'arrete : deux editions de suite n ont rien change au fichier',
  build_fix: 'arrete : trop d echecs de suite sur la meme construction',
  declared: 'arrete : le modele a declare avoir termine sans preuve sur le disque',
  aborted: 'arrete a votre demande',
  context: 'arrete : contexte sature',
  budget: 'arrete : budget de temps ou d appels atteint',
  // -- runtime et modele ----------------------------------------------------
  runtime_offline: 'le moteur d IA ne repond pas',
  runtime_busy: 'le moteur d IA est occupe',
  no_model: 'aucun modele charge',
  model_loading: 'chargement du modele en cours',
  no_project: 'aucun projet ouvert',
  bad_project: 'le dossier du projet est introuvable',
  outside: 'cible hors du projet ouvert',
  outside_project: 'cible hors du projet ouvert',
  protected: 'cible protegee : confirmation explicite exigee',
  not_found: 'cible introuvable',
  not_read: 'le fichier n a pas ete lu d abord',
  ambiguous: 'plusieurs cibles correspondent : il faut choisir',
  already_exists: 'la cible existe deja',
  no_git: 'ce dossier n est pas un depot git',
  git_absent: 'git est introuvable sur cette machine',
  // -- statuts --------------------------------------------------------------
  TERMINE: 'termine',
  PARTIEL: 'partiel',
  ECHEC: 'echec',
  ANNULE: 'annule',
  EN_ATTENTE: 'en attente de votre choix',
  ATTENTE: 'en attente de votre choix',
  already_done: 'deja execute (rien a refaire)',
  done: 'termine',
  error: 'echec',
  ok: 'reussi',
};

// Motifs composes : "approval_denied (refus operateur)" -> on traduit la tete.
function teteDuCode(brut) {
  const s = String(brut == null ? '' : brut).trim();
  const m = s.match(/^([A-Za-z0-9_]+)/);
  return m ? m[1] : s;
}

/**
 * Rend un libelle FRANCAIS pour un code interne. Jamais de code brut a l'ecran.
 * Un texte deja redige (une phrase) est rendu tel quel.
 */
function libelle(code, opts) {
  opts = opts || {};
  const s = String(code == null ? '' : code).trim();
  if (!s) return '';
  if (CODES[s]) return CODES[s];
  const t = teteDuCode(s);
  if (CODES[t]) return CODES[t];
  // Une phrase (elle contient un espace) est deja lisible : on la garde telle
  // quelle. Un code interne, lui, n'a jamais d'espace (p70_fast, await_choice).
  if (/\s/.test(s)) return s;
  if (opts.inconnu) return String(opts.inconnu);
  return 'detail technique (voir le journal)';
}

/** Un texte peut contenir un code interne isole : on le remplace. */
function sansCodeInterne(texte) {
  return String(texte == null ? '' : texte).replace(/\b[a-z][a-z0-9]*(_[a-z0-9]+)+\b/g, (m) => CODES[m] || m);
}

module.exports = { CODES, libelle, sansCodeInterne, teteDuCode };
