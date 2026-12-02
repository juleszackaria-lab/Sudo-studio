'use strict';
/**
 * P73-C : les fonctions de PLATEFORME sans modele.
 *
 * Constat P72 : le produit savait deja lire un diagnostic, des journaux, l'etat
 * du runtime... mais seulement en DONNANT ces outils au modele. Consequence :
 * "lance un diagnostic" coutait un appel modele (parfois 30 s), et quand le
 * modele n'etait pas la, la fonction existait sans jamais repondre.
 *
 * Regle de routage (P73-C) :
 *   1. le VERBE D'OPERATION d'abord (montre/lis/liste = lire ; lance/relance/
 *      execute/verifie = lancer) ;
 *   2. le DOMAINE ensuite (doctor, environnement, journaux, devops, edition,
 *      extensions, runtime, analyse) ;
 *   3. la plateforme passe AVANT le modele : si le couple (verbe, domaine) est
 *      sur, on execute l'outil de plateforme et on rend son resume francais.
 *
 * Garde-fous :
 *   - aucune cible de type chemin (un fichier nomme logs.txt n'est pas un
 *     domaine) ;
 *   - aucune intention de type operation de fichier (supprime/lis/cree... :
 *     le chemin rapide P70 reste prioritaire) ;
 *   - audit/securite/vulnerabilite : laisse au chemin P72 (audit deterministe) ;
 *   - editions : le controle est fait par platform.run (featureAllowed). Une
 *     fonction hors edition repond "non incluse dans votre edition", elle n'est
 *     jamais contournee.
 *
 * ASCII only.
 */

const intent = require('./intent');

// Verbe d'operation -> ce que l'on veut faire.
const RUN_VERBS = ['lance', 'lancer', 'lancez', 'relance', 'relancer', 'relancez',
  'execute', 'executer', 'executez', 'run', 'fais', 'fait', 'fais-moi', 'refais',
  'verifie', 'verifier', 'diagnostique', 'regenerer', 'genere', 'generate',
  'reanalyse', 'reanalyser', 'analyse', 'analyser', 'analyze', 'analyses'];
const READ_VERBS = ['affiche', 'afficher', 'affichez', 'montre', 'montrer', 'montrez',
  'lis', 'lire', 'lisez', 'liste', 'lister', 'listez', 'donne', 'donnez',
  'read', 'show', 'list', 'display', 'etat', 'statut', 'status', 'quel', 'quelle',
  'quels', 'quelles', 'combien', 'quoi', 'resume', 'resumer',
  // P73-C : verbes anglais courants d'une demande de lecture.
  'what', 'which', 'check', 'verifie', 'see', 'get', 'is', 'are'];

// Domaine -> outils de plateforme autorises.
const DOMAINS = [
  {
    name: 'logs',
    words: ['logs', 'log', 'journaux', 'journal', 'trace', 'traces'],
    read: 'logs_read', run: null,
  },
  {
    name: 'devops',
    words: ['devops', 'pipeline', 'pipelines', 'ci/cd', 'cicd', 'dockerfile', 'docker'],
    read: 'devops_read', run: null,
  },
  {
    name: 'license',
    words: ['edition', 'licence', 'license', 'abonnement', 'formule'],
    read: 'license_status', run: null,
  },
  {
    name: 'extensions',
    words: ['extensions', 'extension', 'greffons', 'plugins', 'skills', 'skill',
      'commandes', 'commands', 'agents configures'],
    read: 'extensions_list', run: null,
  },
  {
    name: 'runtime',
    words: ['runtime', 'moteur', 'moteur local', 'modele local', 'local model', 'model server',
      'serveur local', 'backend'],
    read: 'runtime_status', run: null,
  },
  {
    name: 'environment',
    words: ['environnement', 'environment', 'sdk', 'versions', 'outils installes', 'prerequis'],
    read: 'environment_read', run: null,
  },
  {
    name: 'doctor',
    words: ['diagnostic', 'doctor', 'sante', 'doctorrun', 'systeme'],
    read: 'doctor_read', run: 'doctor_run',
  },
  {
    name: 'analysis',
    words: ['analyse', 'analysis', 'reanalyse', 'reanalyser', 'audit du projet', 'cartographie'],
    read: 'project_analysis_read', run: 'project_analysis_run',
  },
];

// Un fichier nomme "logs.txt" ou un dossier "docs/logs" n'est PAS une demande
// de plateforme : la presence d'un chemin disqualifie le routage plateforme.
const LOOKS_LIKE_PATH = /[\/\\]|\.[a-zA-Z0-9]{1,5}\b/;

function fold(s) {
  return String(s || '')
    .toLowerCase()
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[\u2019']/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function hasWord(t, w) {
  if (t.indexOf(w) === -1) return false;
  const i = t.indexOf(w);
  const before = i === 0 ? ' ' : t[i - 1];
  const after = i + w.length >= t.length ? ' ' : t[i + w.length];
  const wordy = (c) => /[a-z0-9_]/.test(c);   // "skill_load" n'est pas "skill"
  // mots composes ("ci/cd") : on se contente de l'inclusion
  if (/[^a-z0-9 ]/.test(w)) return true;
  return !wordy(before) && !wordy(after);
}

/**
 * Decide si la consigne est une demande de plateforme.
 * -> { tool, domain, op, args } | null
 */
function parse(text) {
  const t = fold(text);
  if (!t) return null;
  // 1. jamais pour une operation de fichier (le chemin rapide P70 decide).
  const it = intent.parse(text);
  // "liste les fichiers" = chemin rapide fichier. "liste mes extensions" /
  // "list the logs" = lecture de plateforme : le verbe "lister" ne suffit pas
  // a en faire une operation de fichier.
  const listOnly = it && it.kind === 'file-op' && it.op === 'list';
  if (it && it.kind === 'file-op' && !listOnly) return null;
  if (it && it.kind === 'composed' && (it.parts || []).some((p) => p && p.kind === 'file-op')) return null;
  // 2. jamais pour un chemin explicite.
  if (LOOKS_LIKE_PATH.test(String(text || ''))) return null;
  // 3. audit / securite : perimetre du chemin P72, on ne le double pas.
  if (/\b(audit de securite|securite|security|vulnerab|faill)\b/.test(t)) return null;
  // 3bis. une demande d'EXPLICATION ou de CONFIGURATION n'est pas un appel
  // d'outil : elle demande une phrase, pas un rapport. Le modele repond.
  if (/\b(explique|expliquer|explain|pourquoi|why|comment fonctionne|how does|how do)\b/.test(t)) return null;
  if (/\b(configuration|config|parametres|settings|reglages)\b/.test(t)) return null;

  // 4. le VERBE d'operation d'abord : c'est celui qui apparait EN PREMIER dans
  // la phrase qui commande. "montre l analyse" = lire ; "analyse le projet" et
  // "relance l analyse" = lancer. Un domaine ne decide jamais seul du verbe.
  let op = null;
  let bestPos = Infinity;
  for (const w of RUN_VERBS) {
    const i = t.indexOf(w);
    if (i >= 0 && hasWord(t, w) && i < bestPos) { bestPos = i; op = 'run'; }
  }
  for (const w of READ_VERBS) {
    const i = t.indexOf(w);
    if (i >= 0 && hasWord(t, w) && i < bestPos) { bestPos = i; op = 'read'; }
  }

  // 5. le DOMAINE ensuite (premier mot le plus long = le plus specifique).
  let best = null;
  let bestLen = 0;
  for (const d of DOMAINS) {
    for (const w of d.words) {
      if (hasWord(t, w) && w.length > bestLen) { best = d; bestLen = w.length; }
    }
  }
  if (!best) return null;
  // Sans VERBE d'operation explicite, la plateforme ne repond pas : une
  // consigne longue qui contient le mot "logs" ou "runtime" n'est pas une
  // demande de journaux. C'est ce qui evite de voler un tour au modele.
  if (!op) return null;
  const tool = op === 'run' ? (best.run || best.read) : best.read;
  if (!tool) return null;
  return { tool, domain: best.name, op, args: domainArgs(tool, t) };
}

/** Arguments utiles (journaux : niveau et fichier deduits du texte). */
function domainArgs(tool, t) {
  if (tool !== 'logs_read') return {};
  const a = {};
  if (/\b(error|erreurs|erreur)\b/.test(t)) a.niveau = 'ERROR';
  else if (/\b(warn|avertissements|warning)\b/.test(t)) a.niveau = 'WARN';
  else a.niveau = 'ERROR';
  if (/\bagent\b/.test(t)) a.fichier = 'agent';
  else if (/\bbackend\b/.test(t)) a.fichier = 'backend';
  else if (/\bruntime\b/.test(t)) a.fichier = 'runtime';
  a.lignes = 40;
  return a;
}

/**
 * Execute la demande de plateforme. Aucun appel modele.
 * ctx : { home, root, backendUrl, backendToken, ctxTokens, log }
 * -> null (pas une demande de plateforme) | { handled, tool, domain, text, code, ms }
 */
async function tryHandle(ctx, prompt) {
  const p = parse(prompt);
  if (!p) return null;
  const started = Date.now();
  // P73-C : extensions n'est pas un outil de plateforme du modele (il reste
  // dans la surface du modele) : on lit l'inventaire directement, hors modele.
  if (p.tool === 'extensions_list') {
    let txt = '';
    try { txt = readExtensions(ctx, p.args || {}); }
    catch (e) { txt = 'Inventaire des extensions illisible : ' + String((e && e.message) || e).slice(0, 120); }
    return { handled: true, tool: p.tool, domain: p.domain, code: 'ok',
      text: 'Extensions installees :\n' + txt, ms: Date.now() - started };
  }
  const platform = require('../platform');
  if (!platform.isPlatformTool(p.tool)) return null;
  let r = null;
  try {
    r = await platform.run({
      home: ctx && ctx.home, root: ctx && ctx.root,
      backendUrl: ctx && ctx.backendUrl, backendToken: ctx && ctx.backendToken,
      ctxTokens: (ctx && ctx.ctxTokens) || 4000,
      log: ctx && ctx.log,
    }, p.tool, p.args || {});
  } catch (e) {
    return {
      handled: true, tool: p.tool, domain: p.domain, code: 'platform_error',
      text: 'La fonction ' + p.tool + ' a echoue : ' + String((e && e.message) || e).slice(0, 160) +
        '. Aucun appel modele n a ete fait.',
      ms: Date.now() - started,
    };
  }
  const ms = Date.now() - started;
  const summary = String((r && r.summary) || '').trim();
  // Edition : le refus doit etre DIT tel quel, jamais contourne.
  if (r && !r.ok && r.code === 'not_in_edition') {
    return { handled: true, tool: p.tool, domain: p.domain, code: 'not_in_edition',
      text: String(r.error || 'Fonction non incluse dans votre edition.'), ms };
  }
  if (r && !r.ok) {
    return { handled: true, tool: p.tool, domain: p.domain, code: r.code || 'platform_error',
      text: String(r.error || 'La fonction ' + p.tool + ' n a pas pu repondre.').slice(0, 400), ms };
  }
  if (!summary) {
    return { handled: true, tool: p.tool, domain: p.domain, code: 'empty',
      text: 'La fonction ' + p.tool + ' n a rien renvoye.', ms };
  }
  const entete = HEADERS[p.tool] || ('Plateforme ' + p.tool);
  return { handled: true, tool: p.tool, domain: p.domain, code: 'ok',
    text: entete + '\n' + summary, ms, args: p.args };
}

/** extensions_list : inventaire local, aucun appel modele. */
function readExtensions(ctx, args) {
  const extMod = require('../extensions');
  const inv = extMod.inventory(ctx && ctx.home, ctx && ctx.root);
  const f = String((args && args.kind) || '');
  const lines = [];
  if (!f || f === 'mcp') for (const m of (inv.mcp || [])) lines.push('mcp ' + m.name + (m.enabled ? '' : ' (desactive)') + ' : ' + m.toolCount + ' outils');
  if (!f || f === 'skill') for (const k of (inv.skills || [])) lines.push('skill ' + k.name + (k.active ? '' : ' (inactif)') + ' : ' + (k.description || ''));
  if (!f || f === 'command') for (const c of (inv.commands || [])) lines.push('commande /' + c.name + ' : ' + (c.description || ''));
  if (!f || f === 'agent') for (const g of (inv.agents || [])) { if (!g.builtin) lines.push('agent ' + g.name + ' : ' + (g.description || '')); }
  return lines.length ? (lines.length + ' extension(s) : \n' + lines.slice(0, 30).join('\n')) : 'aucune extension configuree.';
}

const HEADERS = {
  doctor_run: 'Diagnostic du systeme :',
  doctor_read: 'Dernier diagnostic :',
  environment_read: 'Environnement de developpement :',
  logs_read: 'Journaux de l agent :',
  devops_read: 'DevOps du projet :',
  runtime_status: 'Etat du runtime :',
  license_status: 'Edition et licence :',
  project_analysis_read: 'Analyse du projet (dernier resultat) :',
  project_analysis_run: 'Analyse du projet :',
};

module.exports = { parse, tryHandle, fold, hasWord, RUN_VERBS, READ_VERBS, DOMAINS };
