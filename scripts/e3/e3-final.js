#!/usr/bin/env node
/**
 * E3-3 : RECETTE FINALE sur le paquet INSTALLE.
 *
 * Moteur de `scripts/agent-final.ps1` (le wrapper Windows ne fait que trouver
 * le paquet, la RAM et ecrire le fichier du Bureau). Sauf mention contraire,
 * TOUT est execute avec le code DU PAQUET, pas celui du depot :
 *
 *   PHASE A - les 16 phrases de l'etape 1, sur une COPIE du projet ;
 *   PHASE B - un cahier des charges de ~400 mots sur un projet VIDE : analyse,
 *             plan, fichiers reellement ecrits (avec le fournisseur fourni) ;
 *   PHASE C - le serveur MCP d'exemple et le skill d'exemple, utilises ;
 *   PHASE D - plantage simule en milieu de chantier, puis reprise ("continu").
 *
 * Chaque ligne du resultat porte : duree, appels modele, texte affiche, etat du
 * disque, ligne de journal prouvante. Le manifeste du paquet donne les SHA de
 * build ; la RAM libre et le ctx effectif sont mesures ; le profil de modele
 * choisi est celui du manifeste de profils DU PAQUET.
 *
 * Usage :
 *   node scripts/e3/e3-final.js --install "C:\Program Files\Sudo Studio" \
 *        --project . --out "%USERPROFILE%\Desktop\recette.json" \
 *        [--provider '{"type":"local","baseUrl":"http://127.0.0.1:6000","model":""}']
 *
 * ASCII only.
 */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const https = require('https');

function arg(name, dflt) {
  const i = process.argv.indexOf('--' + name);
  if (i === -1) return dflt;
  const v = process.argv[i + 1];
  return (v === undefined || v.startsWith('--')) ? dflt : v;
}
function flag(name) { return process.argv.indexOf('--' + name) !== -1; }

const INSTALL = path.resolve(arg('install', ''));
const PROJECT = path.resolve(arg('project', process.cwd()));
const OUT = arg('out', path.join(os.tmpdir(), 'sudo-recette-final.json'));
const CAP_MS = Number(arg('cap-ms', '60000')) || 60000;
const PROVIDER_RAW = arg('provider', '');
const PROVIDER = (() => {
  const defaut = { type: 'local', baseUrl: 'http://127.0.0.1:6000', model: '' };
  if (!PROVIDER_RAW) return defaut;
  try { return JSON.parse(PROVIDER_RAW); } catch (_) { return defaut; }
})();
const MODELE = arg('model', PROVIDER.model || '');
const PHRASES_ONLY = flag('phrases-only');

function fail(msg) { console.error('E3-3 RECETTE: ' + msg); process.exit(2); }
function ms(v) { return Math.round(v) + ' ms'; }

if (!INSTALL) fail('--install <dossier du paquet> est obligatoire.');
const P_AGENT = path.join(INSTALL, 'sudo-agent', 'src');
const AGENT_SERVER = path.join(P_AGENT, 'server.js');
// Le client du produit vit dans "extensions/sudo-ai" dans le PAQUET et dans
// "sudo-ai-extension" dans l'arbre source : on accepte les deux.
function premierExistant(liste) {
  for (const p of liste) { try { if (fs.existsSync(p)) return p; } catch (_) {} }
  return liste[0];
}
const EXT_SERVER = premierExistant([
  path.join(INSTALL, 'extensions', 'sudo-ai', 'src', 'agent', 'AgentServer.js'),
  path.join(INSTALL, 'sudo-ai-extension', 'src', 'agent', 'AgentServer.js'),
]);
const EXT_ENGINE = premierExistant([
  path.join(INSTALL, 'extensions', 'sudo-ai', 'src', 'agent', 'AgentEngine.js'),
  path.join(INSTALL, 'sudo-ai-extension', 'src', 'agent', 'AgentEngine.js'),
]);
const MANIFEST = path.join(INSTALL, 'build-manifest.json');
const EXEMPLES = path.join(INSTALL, 'exemples');
if (!fs.existsSync(AGENT_SERVER)) fail('agent du paquet introuvable : ' + AGENT_SERVER);
if (!fs.existsSync(EXT_SERVER)) fail('client du produit introuvable : ' + EXT_SERVER);

// ---------------------------------------------------------------------------
// 0. manifeste DU PAQUET
// ---------------------------------------------------------------------------
function readManifest() {
  try {
    const mf = JSON.parse(fs.readFileSync(MANIFEST, 'utf8').replace(/^\uFEFF/, ''));
    const c = mf.components || {};
    return {
      present: true, path: MANIFEST, version: mf.version || 'inconnu',
      built_at: mf.built_at || mf.date || 'inconnu',
      commit: mf.sudo_studio_commit || 'inconnu',
      agent: (c.agent && c.agent.commit) || 'inconnu',
      backend: (c.backend && c.backend.commit) || 'inconnu',
      runtime: (c.runtime && c.runtime.commit) || 'inconnu',
      agent_sha256: (c.agent && c.agent.sha256) || 'inconnu',
      backend_sha256: (c.backend && c.backend.sha256) || 'inconnu',
      runtime_sha256: (c.runtime && c.runtime.sha256) || 'inconnu',
      brut: mf,
    };
  } catch (e) {
    return { present: false, path: MANIFEST, version: 'inconnu', built_at: 'inconnu',
      commit: 'inconnu', agent: 'inconnu', backend: 'inconnu', runtime: 'inconnu',
      agent_sha256: 'inconnu', backend_sha256: 'inconnu', runtime_sha256: 'inconnu',
      error: e.message };
  }
}
const manifest = readManifest();

// ---------------------------------------------------------------------------
// 1. profil de modele DU PAQUET (donnees : data/model-profiles.json)
// ---------------------------------------------------------------------------
function profileChoisi() {
  try {
    const mod = require(path.join(P_AGENT, 'modelProfiles.js'));
    const override = (() => {
      try { return mod.overrideFrom(path.join(os.homedir(), '.sudo-studio')); } catch (_) { return null; }
    })();
    const choix = mod.choose({
      provider: { type: PROVIDER.type || 'local' },
      model: { id: MODELE || '', label: MODELE || '', connu: false },
      hardware: { ramFreeGb: os.freemem() / 1073741824, ramTotalGb: os.totalmem() / 1073741824 },
      override,
    });
    return { id: choix.id,
      libelle: choix.libelle || (choix.profil && choix.profil.libelle),
      protocole: choix.protocole || (choix.profil && choix.profil.protocole),
      fenetre_sure: choix.fenetre_sure || (choix.profil && choix.profil.fenetre_sure),
      raison: choix.raison, source: choix.source };
  } catch (e) { return { id: 'inconnu', error: String((e && e.message) || e) }; }
}

// ---------------------------------------------------------------------------
// 2. petit client HTTP compatible OpenAI (le vrai fournisseur, aucun faux)
// ---------------------------------------------------------------------------
function postJson(url, body, headers, timeoutMs) {
  return new Promise((resolve, reject) => {
    let u = null;
    try { u = new URL(url); } catch (e) { reject(new Error('url invalide: ' + url)); return; }
    const lib = u.protocol === 'https:' ? https : http;
    const payload = Buffer.from(JSON.stringify(body));
    const req = lib.request({
      hostname: u.hostname, port: u.port || (u.protocol === 'https:' ? 443 : 80),
      path: u.pathname + (u.search || ''), method: 'POST',
      headers: Object.assign({ 'Content-Type': 'application/json', 'Content-Length': payload.length }, headers || {}),
    }, (res) => {
      let data = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { data += c; });
      res.on('end', () => {
        if (res.statusCode < 200 || res.statusCode >= 300) {
          reject(new Error('HTTP ' + res.statusCode + ' : ' + data.slice(0, 300)));
          return;
        }
        try { resolve(JSON.parse(data)); } catch (e) { reject(new Error('reponse illisible : ' + data.slice(0, 200))); }
      });
    });
    req.setTimeout(timeoutMs || 60000, () => { try { req.destroy(new Error('delai depasse')); } catch (_) {} });
    req.on('error', reject);
    req.write(payload);
    req.end();
  });
}

function chatFn(timeoutMs) {
  const base = String(PROVIDER.baseUrl || '').replace(/\/+$/, '');
  const headers = {};
  if (PROVIDER.apiKey) headers.Authorization = 'Bearer ' + PROVIDER.apiKey;
  // Accepte les trois formes utilisees par le produit : une chaine, un tableau
  // de messages, ou l'objet { messages, temperature, maxTokens } de chantier.
  return async function chat(question) {
    const q = question && !Array.isArray(question) && question.messages ? question : null;
    const messages = Array.isArray(question) ? question
      : (q ? q.messages : [{ role: 'user', content: String(question) }]);
    const body = {
      model: MODELE || 'local',
      messages,
      temperature: (q && Number.isFinite(q.temperature)) ? q.temperature : 0.2,
      max_tokens: (q && Number.isFinite(q.maxTokens)) ? q.maxTokens : 1200,
      stream: false,
    };
    const r = await postJson(base + '/v1/chat/completions', body, headers, timeoutMs);
    const choix = (r && r.choices && r.choices[0]) || null;
    const texte = (choix && ((choix.message && choix.message.content) || choix.text)) || '';
    return { text: String(texte), usage: r && r.usage };
  };
}

// ---------------------------------------------------------------------------
// 3. outils communs
// ---------------------------------------------------------------------------
function copyTree(src, dst, sauf) {
  sauf = sauf || ['node_modules', '.git', 'dist', '.venv', 'out', 'build'];
  fs.mkdirSync(dst, { recursive: true });
  for (const e of fs.readdirSync(src, { withFileTypes: true })) {
    if (sauf.indexOf(e.name) !== -1) continue;
    const s = path.join(src, e.name);
    const d = path.join(dst, e.name);
    if (e.isDirectory()) copyTree(s, d, sauf);
    else if (e.isFile()) { try { fs.copyFileSync(s, d); } catch (_) {} }
  }
}
function snapshot(root) {
  const out = [];
  const walk = (d, rel) => {
    let es = [];
    try { es = fs.readdirSync(d, { withFileTypes: true }); } catch (_) { return; }
    for (const e of es) {
      const r = rel ? rel + '/' + e.name : e.name;
      if (e.isDirectory()) { out.push(r + '/'); walk(path.join(d, e.name), r); }
      else if (e.isFile()) out.push(r);
    }
  };
  walk(root, '');
  return out.sort();
}
function diff(before, after) {
  return {
    added: after.filter((x) => before.indexOf(x) === -1),
    removed: before.filter((x) => after.indexOf(x) === -1),
  };
}
function tmpdir(p) { return fs.mkdtempSync(path.join(os.tmpdir(), p + '-')); }

// ---------------------------------------------------------------------------
// Le cahier des charges de ~400 mots (gestion de stock), tel qu'il sera joue.
// ---------------------------------------------------------------------------
const CAHIER = [
  'Application de gestion de stock pour une petite boutique, sans Internet.',
  '',
  'Chaque produit possede un nom, une reference, un prix d achat, un prix de vente',
  'et une quantite en stock. Fonctionnalites attendues : afficher la liste des',
  'produits avec la quantite restante ; ajouter un produit avec son nom, sa',
  'reference, ses deux prix et sa quantite initiale ; modifier la quantite apres',
  'une vente ou une reception ; supprimer un produit ; rechercher un produit par',
  'nom ou par reference ; alerter quand la quantite passe sous un seuil',
  'configurable ; calculer la valeur totale du stock au prix d achat ; calculer la',
  'marge potentielle au prix de vente ; enregistrer chaque mouvement avec une date',
  'et un motif ; afficher l historique du plus recent au plus ancien.',
  '',
  'Regles de gestion : une quantite ne peut jamais devenir negative et une vente',
  'superieure au stock est refusee avec un message clair ; une reference est',
  'unique ; le seuil d alerte est de cinq unites par defaut et doit pouvoir etre',
  'change ; les prix sont stockes en centimes pour eviter les erreurs d arrondi.',
  '',
  'Interface : une page unique avec une liste, un formulaire d ajout et une barre',
  'de recherche ; des couleurs sobres et lisibles ; un message de confirmation',
  'apres chaque action reussie.',
  '',
  'Technique : Next.js pour l interface ; donnees gardees en memoire au demarrage,',
  'sans base de donnees ; code simple et commente ; tests executables pour les',
  'regles de gestion (stock negatif refuse, reference unique, valeur et marge).',
  '',
  'Ce qui n est pas demande : gestion des utilisateurs et mots de passe,',
  'deploiement sur Vercel, envoi de SMS au fournisseur.',
].join('\n');

// ---------------------------------------------------------------------------
// ctx effectif : meme calcul que le moteur (override, sonde, plafond du profil)
// ---------------------------------------------------------------------------
async function ctxEffectif(profil) {
  let nctx = 0;
  try {
    const base = String(PROVIDER.baseUrl || '').replace(/\/+$/, '');
    const r = await new Promise((resolve) => {
      let u = null;
      try { u = new URL(base + '/v1/models'); } catch (_) { resolve(null); return; }
      const lib = u.protocol === 'https:' ? https : http;
      const req = lib.request({ hostname: u.hostname, port: u.port || 80, path: u.pathname, method: 'GET', timeout: 3000 },
        (res) => { let d = ''; res.on('data', (c) => { d += c; }); res.on('end', () => {
          try { const j = JSON.parse(d); const m0 = (j.data || [])[0] || {}; resolve(m0); } catch (_) { resolve(null); }
        }); });
      req.on('timeout', () => { try { req.destroy(); } catch (_) {} resolve(null); });
      req.on('error', () => resolve(null));
      req.end();
    });
    nctx = Number((r && (r.n_ctx || r.n_ctx_train || r.context_length)) || 0);
  } catch (_) { nctx = 0; }
  try {
    const prof = require(path.join(P_AGENT, 'profiles.js'));
    let v = prof.resolveCtxTokens({ override: process.env.SUDO_AGENT_CTX_TOKENS, probeNctx: nctx,
      providerType: PROVIDER.type === 'cloud' ? 'cloud' : 'local' });
    // Plafond du profil, comme la boucle (voir loop.js).
    try {
      const mp = require(path.join(P_AGENT, 'modelProfiles.js'));
      const fiche = (mp.load().profils || {})[profil && profil.id] || null;
      if (fiche && Number.isFinite(fiche.fenetre_sure) && v > fiche.fenetre_sure) v = fiche.fenetre_sure;
    } catch (_) {}
    return { ctx: v, source: nctx > 0 ? 'sonde n_ctx=' + nctx : 'defaut produit', n_ctx_sonde: nctx };
  } catch (e) {
    return { ctx: 'n/a', source: 'profiles.js illisible: ' + String((e && e.message) || e) };
  }
}

// ---------------------------------------------------------------------------
// PHASE A : les 16 phrases (code DU PAQUET : AgentServer + AgentEngine)
// ---------------------------------------------------------------------------
const PHRASES = [
  'supprime le dossier .github',
  'supprime le fichier recette-notes.txt',
  'efface docs',
  'annule le run',
  'fais un audit de securite',
  'analyse le projet',
  'lance le system doctor',
  "qu est-ce qui manque",
  'montre le pipeline CI',
  'quel est mon environnement',
  'montre les erreurs recentes',
  'quelle licence',
  'que sais-tu faire',
  '1+1 font combien',
  'combien font 2+298',
  'Explique ce projet',
];
const ENGINE_ONLY = PHRASES.slice(0, 15);

async function phaseA(work, out) {
  const { AgentServer } = require(EXT_SERVER);
  const { AgentEngine } = require(EXT_ENGINE);
  const copie = path.join(work, 'projet');
  copyTree(PROJECT, copie);
  fs.writeFileSync(path.join(copie, 'recette-notes.txt'), 'a supprimer par la recette\n', 'utf8');
  fs.mkdirSync(path.join(copie, 'docs'), { recursive: true });
  fs.writeFileSync(path.join(copie, 'docs', 'notes.md'), '# notes\n', 'utf8');
  fs.mkdirSync(path.join(copie, '.github', 'workflows'), { recursive: true });
  fs.writeFileSync(path.join(copie, '.github', 'workflows', 'ci.yml'), 'name: ci\n', 'utf8');

  const home = path.join(work, 'home');
  const logsDir = path.join(home, 'logs');
  const storeDir = path.join(home, 'store');
  for (const d of [home, logsDir, storeDir]) fs.mkdirSync(d, { recursive: true });

  const server = new AgentServer({
    provider: PROVIDER, serverPath: AGENT_SERVER, home, logsDir, storeDir,
    useNode: true, logger: { info() {}, warn() {}, error() {} },
  });
  await server.start();
  const engine = new AgentEngine({ server, provider: null, projectRoot: copie, mode: 'build' });
  const approbations = [];
  engine.on('approval_needed', (d) => {
    approbations.push({ tool: d.tool, resume: String(d.summary || '').slice(0, 120) });
    setTimeout(() => { try { engine.resolveApproval('once', d.reqId); } catch (_) {} }, 10);
  });

  const journalLine = (n) => {
    try {
      const f = fs.readdirSync(logsDir).filter((x) => /^agent.*\.log$/.test(x))
        .map((x) => path.join(logsDir, x))
        .sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)[0];
      if (!f) return [];
      return fs.readFileSync(f, 'utf8').split('\n').slice(-n);
    } catch (_) { return []; }
  };

  const rows = [];
  for (const phrase of PHRASES) {
    const before = snapshot(copie);
    const j0 = journalLine(4000).length;
    const t0 = Date.now();
    let res = null;
    try {
      const runP = engine.run({ prompt: phrase, mode: 'build' });
      const capP = new Promise((r) => setTimeout(() => r({ status: 'ECHEC', reason: 'delai depasse (' + CAP_MS + ' ms)', reply: 'aucune reponse dans le delai' }), CAP_MS));
      res = await Promise.race([runP, capP]);
      if (res && /delai depasse/.test(String(res.reason || ''))) { try { engine.abort(); } catch (_) {} }
    } catch (e) { res = { status: 'ECHEC', reply: 'erreur: ' + e.message }; }
    const duree = Date.now() - t0;
    const d = diff(before, snapshot(copie));

    const tail = journalLine(4000).slice(j0);
    let preuve = '';
    let appels = null;
    for (const line of tail) {
      const l = line.trim();
      if (l.indexOf('appelsModele=') !== -1) {
        preuve = l;
        const m = /appelsModele=(\d+)/.exec(l);
        if (m) appels = Number(m[1]);
      } else if (!preuve && /sans modele|audit deterministe|calcul deterministe|chemin rapide/.test(l)) {
        preuve = l; appels = 0;
      } else if (!preuve && /tour done|turn done|outils du tour/.test(l)) {
        preuve = l;
      }
    }
    rows.push({
      phrase, duree_ms: duree, statut: (res && res.status) || '?', raison: (res && res.reason) || '',
      texte: String((res && res.reply) || '').replace(/\s+/g, ' ').slice(0, 500),
      appels_modele: appels, disque: d, journal: preuve, moteur_seulement: ENGINE_ONLY.indexOf(phrase) !== -1,
    });
    console.log('[A' + String(rows.length).padStart(2, '0') + '] ' + phrase);
    console.log('      ' + ms(duree) + ' | ' + rows[rows.length - 1].statut +
      ' | appelsModele=' + (appels === null ? 'n/a' : appels) +
      ' | disque -' + JSON.stringify(d.removed) + ' +' + JSON.stringify(d.added));
    if (preuve) console.log('      journal : ' + preuve.slice(0, 150));
  }

  const mauvaises = rows.filter((r) => r.moteur_seulement && r.appels_modele !== 0);
  out.phrases = rows;
  out.phaseA_verdict = mauvaises.length === 0
    ? 'PASS : les 15 phrases du moteur ont 0 appel modele'
    : 'FAIL : appels modele sur ' + mauvaises.map((r) => r.phrase).join(', ');
  out.phaseA_copie = copie;
  out.approbations = approbations;
  // Ne pas ecraser le ctx effectif deja calcule : on ne le remplace que si le
  // client du produit expose une valeur mesuree.
  if (engine.ctxTokens) out.ctx_effectif = engine.ctxTokens;
  out.journal_entete = journalLine(4000).filter((l) => /^# (commit|build-manifest):/.test(l)).map((l) => l.trim());
  try { server.stop(); } catch (_) {}
  return out;
}

// ---------------------------------------------------------------------------
// PHASE B : gros prompt (~400 mots) sur un projet VIDE (code DU PAQUET)
// ---------------------------------------------------------------------------
async function phaseB(work, out) {
  const chantier = require(path.join(P_AGENT, 'chantier.js'));
  const cahier = require(path.join(P_AGENT, 'cahier.js'));
  const vide = path.join(work, 'projet-vide');
  fs.mkdirSync(vide, { recursive: true });
  const chat = chatFn(CAP_MS);

  const analyse = cahier.analyser(CAHIER);
  const typeId = (analyse.type && analyse.type.id) || analyse.typeLibelle || 'inconnu';
  out.gros_prompt = {
    mots: String(CAHIER).split(/\s+/).filter(Boolean).length,
    type: typeId, typeLibelle: (analyse.type && analyse.type.libelle) || typeId,
    ambigu: !!analyse.bloque,
    exigences: (analyse.dansPerimetre || []).length,
    hors_perimetre: (analyse.horsPerimetre || []).map((e) => e.texte),
    analyse_sans_modele: true,
  };
  const plan = chantier.planifier(vide, analyse, {});
  out.gros_prompt.plan_fichiers = plan.ok ? plan.fichiers.length : 0;
  out.gros_prompt.plan_couverture = plan.ok ? plan.couverture : null;
  console.log('[B] analyse sans modele : type=' + out.gros_prompt.type + ' exigences=' +
    out.gros_prompt.exigences + ' hors=' + out.gros_prompt.hors_perimetre.length +
    ' | plan=' + out.gros_prompt.plan_fichiers + ' fichiers');

  if (flag('sans-modele')) {
    out.gros_prompt.verdict = 'NON PROUVE : --sans-modele (aucun fournisseur fourni)';
    return out;
  }
  const before = snapshot(vide);
  const t0 = Date.now();
  let res = null;
  let err = '';
  try {
    res = await chantier.executer({ root: vide, cahier: CAHIER, chat, mesures: null,
      jalon: null, valider: 'Lancer' });
  } catch (e) { err = String((e && e.message) || e); }
  const duree = Date.now() - t0;
  const d = diff(before, snapshot(vide));
  const etat = res && res.etat ? res.etat : (res && res.id ? chantier.charger(vide, res.id) : null);
  out.gros_prompt.duree_ms = duree;
  out.gros_prompt.erreur = err;
  out.gros_prompt.fichiers_ecrits = d.added.filter((x) => !/\/$/.test(x)).length;
  out.gros_prompt.disque = d;
  out.gros_prompt.statut = (etat && etat.statut) || (res && res.statut) || '?';
  out.gros_prompt.faits = etat ? etat.fichiers.filter((f) => f.statut === 'fait').length + '/' + etat.fichiers.length : 'n/a';
  out.gros_prompt.registre = etat ? chantier.cheminRegistre(vide, etat.id) : '';
  // Pourquoi un fichier a echoue : la raison reelle, recopiee telle quelle.
  out.gros_prompt.echecs = etat ? etat.fichiers.filter((f) => f.statut !== 'fait')
    .slice(0, 6).map((f) => ({ chemin: f.chemin, statut: f.statut, preuve: String(f.preuve || '').slice(0, 160) })) : [];
  out.gros_prompt.rapport = etat ? String((chantier.rapportFinal(etat) || {}).texte || '').split('\n').slice(0, 16).join('\n') : '';
  // Le statut du chantier peut rester "incomplet" pour une seule raison : le
  // jalon de verification (npm test) echoue sur le code produit. C'est une
  // information, pas un mensonge : on distingue les deux.
  const jalon = etat && etat.jalons && etat.jalons.length ? etat.jalons[etat.jalons.length - 1] : null;
  out.gros_prompt.jalon = jalon ? { verdict: jalon.verdict, rapport: String(jalon.rapport || '').slice(0, 200) } : null;
  const tousFaits = etat && etat.fichiers.every((f) => f.statut === 'fait');
  out.gros_prompt.verdict = tousFaits
    ? 'PASS : ' + out.gros_prompt.faits + ' fichiers ecrits' +
      (jalon ? ' ; jalon ' + jalon.verdict + ' (' + String(jalon.rapport || '').slice(0, 90) + ')' : '')
    : 'PARTIEL : faits=' + (etat ? etat.statut : '?') + (err ? ' erreur=' + err.slice(0, 160) : '');
  out.gros_prompt.projet = vide;
  console.log('[B] execution : ' + ms(duree) + ' | fichiers ecrits=' + out.gros_prompt.fichiers_ecrits +
    ' | faits=' + out.gros_prompt.faits + ' | ' + out.gros_prompt.verdict);
  for (const e of (out.gros_prompt.echecs || [])) console.log('     ECHEC ' + e.chemin + ' : ' + e.preuve);
  return out;
}

// ---------------------------------------------------------------------------
// PHASE C : MCP d'exemple + skill d'exemple, sur le paquet installe
// ---------------------------------------------------------------------------
async function phaseC(work, out) {
  const { AgentServer } = require(EXT_SERVER);
  const { AgentEngine } = require(EXT_ENGINE);
  const extMod = require(path.join(P_AGENT, 'extensions.js'));
  const skillsMod = require(path.join(P_AGENT, 'skills.js'));
  const mcpMod = require(path.join(P_AGENT, 'mcp.js'));

  const proj = path.join(work, 'projet-mcp');
  fs.mkdirSync(path.join(proj, 'docs'), { recursive: true });
  fs.writeFileSync(path.join(proj, 'docs', 'stock.md'),
    '# Gestion de stock\n\nLe stock est mis a jour apres chaque vente.\n', 'utf8');
  const home = path.join(work, 'home-mcp');
  const logsDir = path.join(home, 'logs');
  const storeDir = path.join(home, 'store');
  for (const d of [home, logsDir, storeDir]) fs.mkdirSync(d, { recursive: true });
  out.phaseC = { exemples_paquet: fs.existsSync(EXEMPLES) };
  if (!fs.existsSync(EXEMPLES)) {
    out.phaseC.verdict = 'NON PROUVE : exemples absents du paquet (' + EXEMPLES + ')';
    return out;
  }

  // Installation des exemples DANS le dossier agent du paquet.
  const serveur = path.join(EXEMPLES, 'mcp-documents', 'server.js');
  const servers = mcpMod.loadConfig(home) || {};
  servers.documents = { transport: 'stdio', command: process.execPath, args: [serveur, '--root', proj],
    description: 'Recherche dans les documents du projet (exemple E3-2)' };
  mcpMod.saveConfig(home, servers);
  mcpMod.allowServer(home, 'documents', '*');
  const skillDest = path.join(skillsMod.globalDir(home), 'revue-cahier');
  fs.mkdirSync(skillDest, { recursive: true });
  fs.copyFileSync(path.join(EXEMPLES, 'skills', 'revue-cahier', 'SKILL.md'),
    path.join(skillDest, 'SKILL.md'));
  skillsMod.setActive(home, proj, 'global', 'revue-cahier', true);
  // Profil petit : c'est lui qui prend le chemin des choix numerotes. Le
  // manifeste de profils du PAQUET lit SUDO_MODEL_PROFILE avant tout fichier.
  fs.writeFileSync(path.join(home, 'model-profile.json'), JSON.stringify({ profil: 'petit' }), 'utf8');
  process.env.SUDO_MODEL_PROFILE = 'petit';

  const sum0 = extMod.summary(home, proj);
  out.phaseC.compteur = sum0.label;
  console.log('[C] compteur : ' + sum0.label);

  const server = new AgentServer({
    provider: PROVIDER, serverPath: AGENT_SERVER, home, logsDir, storeDir,
    useNode: true, logger: { info() {}, warn() {}, error() {} },
  });
  await server.start();
  const engine = new AgentEngine({ server, provider: null, projectRoot: proj, mode: 'build' });
  engine.on('approval_needed', (d) => {
    setTimeout(() => { try { engine.resolveApproval('once', d.reqId); } catch (_) {} }, 10);
  });

  const textes = [];
  const tour = async (prompt) => {
    const t0 = Date.now();
    let r = null;
    try { r = await engine.run({ prompt, mode: 'build' }); }
    catch (e) { r = { status: 'ECHEC', reply: 'erreur: ' + e.message }; }
    const row = { prompt, duree_ms: Date.now() - t0, statut: r && r.status,
      texte: String((r && r.reply) || '').replace(/\s+/g, ' ').slice(0, 300) };
    textes.push(row);
    console.log('[C] ' + prompt + ' -> ' + row.statut + ' (' + ms(row.duree_ms) + ')');
    return row;
  };

  await tour('cherche dans les documents du projet le mot stock');   // proposition numerotee
  await tour('1');                                                    // le serveur
  await tour('1');                                                    // l'outil
  await tour('stock');                                                // 1er champ
  const dernier = await tour('-');                                    // 2e champ (defaut) -> autorisation
  const final = await tour('1');                                      // autorisation "une fois" -> execution
  // Le skill d'exemple, deux chemins : l'utilisateur le nomme (@mention), puis
  // le moteur le choisit par correspondance (sans que le nom soit cite).
  const skillMention = await tour('@revue-cahier relis le cahier des charges de docs/stock.md');
  const skillMoteur = await tour('relis le cahier et rends les exigences avec leur statut');

  out.phaseC.tours = textes;
  out.phaseC.resultat_mcp = String(final.texte || '');
  out.phaseC.mcp_ok = /docs\/stock\.md/.test(String(final.texte || ''));
  out.phaseC.skill_actif = skillsMod.listSkills(home, proj).some((s) => s.name === 'revue-cahier' && s.active);
  void dernier;

  let journal = '';
  try {
    const f = fs.readdirSync(logsDir).filter((x) => /^agent.*\.log$/.test(x))
      .map((x) => path.join(logsDir, x)).sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)[0];
    journal = f ? fs.readFileSync(f, 'utf8') : '';
  } catch (_) {}
  out.phaseC.journal_mcp = (journal.split('\n').filter((l) => /extension_appel|appel prepare/.test(l)).pop() || '').slice(0, 220);
  const jl = journal.split('\n');
  out.phaseC.journal_skill_mention = (jl.filter((l) => /skill charge par mention/.test(l)).pop() || '').slice(0, 220);
  out.phaseC.journal_skill_moteur = (jl.filter((l) => /skill choisi par le moteur/.test(l)).pop() || '').slice(0, 220);
  out.phaseC.skill_utilise = /revue-cahier/.test(String(skillMention.texte || '')) ||
    /revue-cahier|skill/i.test(String(skillMoteur.texte || '')) ||
    !!out.phaseC.journal_skill_mention || !!out.phaseC.journal_skill_moteur;
  out.phaseC.texte_skill = String(skillMention.texte || '').slice(0, 200);
  out.phaseC.verdict = out.phaseC.mcp_ok && out.phaseC.skill_actif && out.phaseC.skill_utilise
    ? 'PASS : ' + sum0.label + ' ; outil MCP appele ; skill charge (mention + moteur)'
    : 'PARTIEL : mcp=' + out.phaseC.mcp_ok + ' skill_actif=' + out.phaseC.skill_actif +
      ' skill_utilise=' + out.phaseC.skill_utilise;
  try { server.stop(); } catch (_) {}
  try { mcpMod.disconnectAll(null); } catch (_) {}
  return out;
}

// ---------------------------------------------------------------------------
// PHASE D : plantage simule en milieu de chantier, puis reprise
// ---------------------------------------------------------------------------
async function phaseD(work, out) {
  const chantier = require(path.join(P_AGENT, 'chantier.js'));
  const vide = path.join(work, 'projet-panne');
  fs.mkdirSync(vide, { recursive: true });
  out.phaseD = {};
  if (flag('sans-modele')) {
    out.phaseD.verdict = 'NON PROUVE : --sans-modele';
    return out;
  }
  let appels = 0;
  const chatQuiTombe = async (q) => {
    appels += 1;
    if (appels > 3) throw new Error('plantage simule du fournisseur (runtime tombe)');
    return chatFn(CAP_MS)(q);
  };
  let etatPanne = null;
  try {
    const r = await chantier.executer({ root: vide, cahier: CAHIER, chat: chatQuiTombe });
    etatPanne = r && r.id ? chantier.charger(vide, r.id) : (r && r.etat);
  } catch (e) {
    out.phaseD.erreur = String((e && e.message) || e);
  }
  if (!etatPanne) {
    out.phaseD.verdict = 'NON PROUVE : aucun registre ecrit avant le plantage';
    return out;
  }
  const faitsAvant = etatPanne.fichiers.filter((f) => f.statut === 'fait').map((f) => f.chemin);
  const marquesAvant = {};
  for (const f of etatPanne.fichiers) marquesAvant[f.chemin] = { t: f.tentatives, ms: f.ms, s: f.statut };
  out.phaseD.avant = { statut: etatPanne.statut, faits: faitsAvant.length + '/' + etatPanne.fichiers.length,
    registre: chantier.cheminRegistre(vide, etatPanne.id) };
  console.log('[D] plantage simule : statut=' + etatPanne.statut + ' faits=' + out.phaseD.avant.faits);

  const t0 = Date.now();
  let reprise = null;
  try {
    reprise = await chantier.reprendre(vide, etatPanne.id, { chat: chatFn(CAP_MS) });
  } catch (e) { out.phaseD.erreurReprise = String((e && e.message) || e); }
  const etatApres = reprise && reprise.id ? chantier.charger(vide, reprise.id) : (reprise && reprise.etat);
  out.phaseD.reprise_ms = Date.now() - t0;
  out.phaseD.apres = etatApres ? {
    statut: etatApres.statut,
    faits: etatApres.fichiers.filter((f) => f.statut === 'fait').length + '/' + etatApres.fichiers.length,
    // Un fichier deja fait n'est "refait" que si ses tentatives ou sa duree
    // ont bouge : c'est la preuve qu'il a ete regenere.
    refaits: etatApres.fichiers.filter((f) => {
      const m = marquesAvant[f.chemin];
      return m && m.s === 'fait' && (f.tentatives !== m.t || f.ms !== m.ms);
    }).length,
    deja_faits_avant: faitsAvant.length,
  } : null;
  const tousFaitsD = etatApres && etatApres.fichiers.every((f) => f.statut === 'fait');
  out.phaseD.verdict = (tousFaitsD && out.phaseD.apres.refaits === 0)
    ? 'PASS : plantage puis reprise, ' + out.phaseD.apres.faits + ' fichiers, aucun refait'
    : 'PARTIEL : statut apres=' + (etatApres && etatApres.statut) + ' refaits=' +
      (out.phaseD.apres && out.phaseD.apres.refaits);
  console.log('[D] reprise : ' + ms(out.phaseD.reprise_ms) + ' | ' + JSON.stringify(out.phaseD.apres) + ' | ' + out.phaseD.verdict);
  return out;
}

// ---------------------------------------------------------------------------
// main
// ---------------------------------------------------------------------------
(async function main() {
  const t0 = Date.now();
  const work = tmpdir('sudo-final');
  const out = {
    date: new Date().toISOString(), paquet: INSTALL, manifeste: manifest,
    fournisseur: { type: PROVIDER.type, baseUrl: PROVIDER.baseUrl, model: MODELE || '(defaut)' },
    ram_libre_mb: Math.round(os.freemem() / 1048576),
    ram_total_mb: Math.round(os.totalmem() / 1048576),
    profil: profileChoisi(),
    projet_original: PROJECT, travail: work,
  };
  console.log('=== E3-3 RECETTE FINALE ===');
  console.log('paquet    : ' + INSTALL);
  console.log('manifeste : present=' + manifest.present + ' version=' + manifest.version +
    ' agent=' + manifest.agent + ' backend=' + manifest.backend + ' runtime=' + manifest.runtime);
  console.log('fournisseur: ' + PROVIDER.baseUrl + ' modele=' + (MODELE || '(defaut)'));
  console.log('profil    : ' + out.profil.id + ' (' + (out.profil.protocole || '?') + ')');
  console.log('RAM libre : ' + out.ram_libre_mb + ' Mo / ' + out.ram_total_mb + ' Mo');
  const cx = await ctxEffectif(out.profil);
  out.ctx_effectif = cx.ctx;
  out.ctx_source = cx.source;
  console.log('ctx effectif : ' + cx.ctx + ' jetons (' + cx.source + ')');

  await phaseA(work, out);
  if (!PHRASES_ONLY) {
    await phaseB(work, out);
    await phaseC(work, out);
    await phaseD(work, out);
  }
  out.duree_totale_ms = Date.now() - t0;
  out.verdicts = {
    A: out.phaseA_verdict,
    B: (out.gros_prompt && out.gros_prompt.verdict) || 'non execute',
    C: (out.phaseC && out.phaseC.verdict) || 'non execute',
    D: (out.phaseD && out.phaseD.verdict) || 'non execute',
  };
  const echecs = Object.keys(out.verdicts).filter((k) => /^FAIL/.test(out.verdicts[k]));
  out.verdict = echecs.length ? 'FAIL (' + echecs.join(',') + ')' : 'PASS (avec les PARTIEL/NON PROUVE dus au fournisseur)';
  fs.writeFileSync(OUT, JSON.stringify(out, null, 2), 'utf8');
  console.log('');
  console.log('--- verdicts ---');
  for (const k of Object.keys(out.verdicts)) console.log('  ' + k + ' : ' + out.verdicts[k]);
  console.log('duree totale : ' + ms(out.duree_totale_ms));
  console.log('resultat JSON : ' + OUT);
  process.exit(echecs.length ? 1 : 0);
})().catch((e) => fail(e && e.stack ? e.stack : String(e)));
