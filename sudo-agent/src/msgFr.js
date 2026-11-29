// SUDO STUDIO - P72-D19 : AUCUN code interne a l ecran.
//
// Les evenements gardent leurs codes machine (status/reason/stopReason/error.code),
// mais chaque code porte aussi sa phrase francaise. L interface affiche la
// phrase ; le code reste dans le journal et dans le JSON pour les tests.
// Ce fichier est la SEULE source de la table de correspondance.
'use strict';

const MESSAGES = {
  // statuts de tour
  TERMINE: 'Termine',
  PARTIEL: "Partiel : la demande n'est pas terminee",
  ECHEC: 'Echec : rien de valide n\'a ete produit',
  'en cours': 'En cours',

  // raisons d arret (stopReason / reason)
  await_choice: 'Une question attend votre reponse',
  loop: 'Arret : la meme action se repetait sans progresser',
  max_iters: 'Arret : nombre maximal d etapes atteint',
  declared: 'Arret : le modele a declare avoir termine sans preuve sur le disque',
  aborted: 'Arret a votre demande',
  runtime_offline: 'Le runtime IA ne repond pas (port 6000)',
  budget: 'Arret : budget de temps ou d appels atteint',
  need_approval: 'Une autorisation est necessaire pour continuer',

  // codes d erreur d outil
  not_file: "La cible n'est pas un fichier (dossier ou chemin invalide)",
  not_found: "La cible n'existe pas",
  not_dir: "La cible n'est pas un dossier",
  not_a_repo: "Ce dossier n'est pas un depot git",
  already_exists: 'La cible existe deja',
  locked: 'Fichier verrouille ou en lecture seule',
  outside_project: 'Cible hors du projet : refusee',
  protected: 'Cible protegee : confirmation explicite exigee',
  ambiguous: 'Plusieurs cibles correspondent : il faut choisir',
  too_big: 'Trop volumineux pour etre restaure sans confirmation',
  offline: 'Pas de reseau : installation impossible pour le moment',
  timeout: "Delai depasse sur cette operation",
  denied: "Refuse par l'operateur",
};

/** Traduit un code ; renvoie une phrase neutre si le code est inconnu. */
function fr(code) {
  const k = String(code == null ? '' : code);
  if (!k) return '';
  // P72-D19 : un code NON repertorie ne doit pas non plus apparaitre a l ecran.
  // La phrase reste neutre ; le code brut vit dans le journal et dans le JSON.
  return MESSAGES[k] || 'Statut interne non repertorie (le journal garde le code exact)';
}

/** Vrai si le code est connu (utile aux tests de couverture). */
function known(code) { return Object.prototype.hasOwnProperty.call(MESSAGES, String(code)); }

/** Enrichit un evenement de tour : ajoute statusText / reasonText / codeText. */
function describeEvent(evt) {
  if (!evt || typeof evt !== 'object') return evt;
  const out = evt;
  try {
    if (out.status && known(out.status)) out.statusText = fr(out.status);
    const rs = out.stopReason || out.reason;
    if (rs) out.reasonText = fr(rs);
    if (out.error && typeof out.error === 'object' && out.error.code) out.error.text = fr(out.error.code);
    else if (typeof out.error === 'string' && known(out.error)) out.errorText = fr(out.error);
  } catch (_) { /* jamais bloquant */ }
  return out;
}

module.exports = { MESSAGES, fr, known, describeEvent };
