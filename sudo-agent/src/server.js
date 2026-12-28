// Sudo Agent core server (P24, step 1). Sessions, SSE message stream, cancel,
// tool registry (empty), permissions, providers. Localhost only, token auth on
// EVERY endpoint (health included). Stdlib only. ASCII only.
'use strict';

const http = require('http');
const crypto = require('crypto');
const path = require('path');
// P74-16 : mode etanche strict. Lit le meme etat que le backend
// (<state>/sealed_mode.json) et bloque toute connexion non locale.
try { require('./utils/netGuard').install(); } catch (e) { /* garde best effort : journalise plus bas */ }

const { createLogger, newCorr, corrFromReq, maskSecrets, gatherSessionInfo } = require('./journal');
const msgFr = require('./msgFr');
const { createStore } = require('./store');
const { createRegistry } = require('./registry');
const { normalizeConfig, probeProvider, waitForRuntime, chatOnce } = require('./providers');
const { runTurn, abortRun } = require('./loop');
const toolMod = require('./tools');
const permMod = require('./permissions');
const ckptMod = require('./checkpoints');
const modesMod = require('./modes');
const mcpMod = require('./mcp');
const keyringMod = require('./keyring');
const skillsMod = require('./skills');
const commandsMod = require('./commands');
const agentsMod = require('./agents');
const rulesMod = require('./rules');
const extMod = require('./extensions');
const jobMod = require('./job'); // P56-4: etat des projets (reprise)
const pmapMod = require('./projectmap');
const execMod = require('./exec');
const hardwareMod = require('./hardware');
const profilesMod = require('./modelProfiles');
const probeMod = require('./providerProbe');
const guidedTurnMod = require('./guidedTurn');
const chantierMod = require('./chantier');
const cahierMod = require('./cahier');

const HOST = '127.0.0.1';
const MAX_BODY = 1024 * 1024; // 1 MB

function version() {
  if (process.env.SUDO_AGENT_VERSION) return String(process.env.SUDO_AGENT_VERSION).slice(0, 32);
  try { return String(require('../package.json').version || '1.0.0'); }
  catch (_) { return '1.0.0'; }
}

function safeEqual(a, b) {
  const x = Buffer.from(String(a || ''));
  const y = Buffer.from(String(b || ''));
  if (x.length !== y.length) return false;
  try { return crypto.timingSafeEqual(x, y); }
  catch (_) { return false; }
}

function sendJson(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(body) });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY) { reject(Object.assign(new Error('body too large'), { code: 413 })); try { req.destroy(); } catch (_) {} return; }
      chunks.push(c);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw) { resolve({}); return; }
      try { resolve(JSON.parse(raw)); }
      catch (_) { reject(Object.assign(new Error('invalid JSON body'), { code: 400 })); }
    });
    req.on('error', reject);
  });
}

function publicProvider(cfg) {
  if (!cfg) return { configured: false };
  let base = '';
  try {
    const u = new URL(cfg.baseUrl);
    u.username = ''; u.password = '';
    base = u.toString().replace(/\/+$/, '');
  } catch (_) { base = ''; }
  // NEVER include apiKey.
  return { configured: true, type: cfg.type, model: cfg.model || '', baseUrl: base };
}


// E2-1 : contexte MATERIEL + PROFIL DE MODELE, calcule une fois au demarrage.
// Aucun modele n'est appele ici : on lit le disque, le systeme et le manifeste.
let ctxMateriel = null;
function contexteMateriel(providerCfg, catalogueFile) {
  if (ctxMateriel) return ctxMateriel;
  const hw = hardwareMod.detect();
  let model = { id: (providerCfg && providerCfg.model) || null, connu: false, paramsB: null };
  try {
    const cat = JSON.parse(require('fs').readFileSync(catalogueFile ||
      path.join(__dirname, '..', '..', 'models-manifest.json'), 'utf8'));
    const liste = Array.isArray(cat.models) ? cat.models : [];
    // Le fournisseur peut nommer le modele "Qwen/....-7B-Instruct-GGUF" alors que
    // le catalogue le publie sous "bartowski/....-7B-Instruct-GGUF" : on compare
    // le DERNIER segment de l identifiant, sans le prefixe d editeur.
    const court = (x) => String(x || '').split('/').pop().toLowerCase().replace(/\.gguf$/, '');
    const trouve = liste.find((m) => m && (m.id === model.id || m.label === model.id ||
      court(m.id) === court(model.id) || court(m.file) === court(model.id)));
    if (trouve) {
      model.connu = true;
      model.label = trouve.label || trouve.id;
      model.paramsB = profilesMod.paramsFromText(trouve.label) || profilesMod.paramsFromText(trouve.id);
    }
  } catch (_) { /* catalogue illisible : le profil prudent fera son travail */ }
  // Un manifeste de profils absent ou casse ne doit JAMAIS faire taire le
  // journal : on degrade le profil, on le dit, et l en-tete est ecrit quand meme.
  let choix = null;
  try {
    choix = profilesMod.choose({
      hardware: hw, model: model,
      provider: { type: (providerCfg && providerCfg.type === 'cloud') ? 'externe' : 'local' },
      override: profilesMod.overrideFrom(process.env.SUDO_AGENT_HOME || undefined),
    });
  } catch (e) {
    choix = {
      id: 'indisponible', libelle: 'profil indisponible', protocole: 'non determine',
      outils_max: null, fenetre_sure: null, budget_prompt_pct: null, taille_etape: null,
      raison: 'manifeste de profils illisible : ' + String((e && e.message) || e).slice(0, 120),
      source: 'auto', version: null,
      avertissement: 'Manifeste de profils absent ou invalide : le produit ne devine ni la fenetre sure ni la surface d outils.',
    };
  }
  let reco = { recommande: null, motif: 'catalogue illisible', autres: [] };
  try { reco = profilesMod.recommend(hw); } catch (_) { /* deja par defaut */ }
  ctxMateriel = {
    hardware: hw,
    hardwareLine: hardwareMod.describe(hw),
    model: model,
    profil: choix,
    profilLine: profilesMod.describe(choix),
    recommandation: reco,
    recommandationLine: reco && reco.recommande
      ? (reco.recommande.label + ' : ' + reco.motif) : 'aucune recommandation',
  };
  return ctxMateriel;
}

function createApp(opts) {
  opts = opts || {};
  const authToken = opts.authToken;
  const store = opts.store;
  const registry = opts.registry;
  const log = opts.log;
  const ver = opts.version || '1.0.0';
  const bootAt = Date.now();
  const runs = new Map();
  const pending = new Map(); // approvalId -> { request, sessionId }
  const waiters = new Map(); // P52: approvalId -> { resolve, sessionId } (paused turns)
  const sessionRules = new Map(); // sessionId -> Set(ruleKey)
  const home = process.env.SUDO_STUDIO_HOME || (function () { try { return require('os').homedir(); } catch (_) { return process.cwd(); } })();
  // P25: populate the tool registry (handlers wired to the real pipeline).
  try {
    for (const name of toolMod.toolNames()) {
      const def = toolMod.TOOLS[name];
      registry.registerTool({ name, description: def.description, danger: def.danger, handler: (ctx, args) => toolMod.executeTool(ctx, name, args, {}) });
    }
  } catch (_) {}
  let provider = opts.provider || null; // normalized config or null
  let providerIssue = opts.providerIssue || null;

  function authed(req) {
    const h = req.headers && req.headers.authorization;
    if (!h || typeof h !== 'string') return false;
    const m = h.match(/^Bearer\s+(.+)$/);
    if (!m) return false;
    return safeEqual(m[1], authToken);
  }

  function handler(req, res) {
    const corr = corrFromReq(req);
    const t0 = Date.now();
    const url = new URL(req.url || '/', 'http://x');
    const p = url.pathname || '/';
    // P53-6: approval polling is a heartbeat, not an event: it lands in
    // DEBUG (off by default) so ten idle minutes write a handful of lines.
    // P61-13: le journal ne doit pas etre noye par l'interrogation de l'UI.
    // Approbations, jobs, extensions, sante et sessions sont des POLLS :
    // niveau debug (visibles avec SUDO_AGENT_LOG_LEVEL=debug), jamais info.
    const isApprovalPoll = req.method === 'GET' && /^\/sessions\/[A-Za-z0-9_-]{1,64}\/approvals$/.test(p);
    const isPoll = isApprovalPoll ||
      (req.method === 'GET' && (/^\/jobs(\?|$)/.test(p) || /^\/extensions\//.test(p) ||
        p === '/health' || p === '/sessions' || p === '/permissions' || p === '/providers' || p === '/tools' || p === '/profile'));
    const done = (code) => {
      if (!log) return;
      try {
        const f = { method: req.method, path: p, code, ms: Date.now() - t0 };
        if (isPoll) log.debug('http', f, corr);
        else log.info('http', f, corr);
      } catch (_) {}
    };

    if (!authed(req)) { sendJson(res, 401, { error: 'authentification requise.' }); done(401); return; }

    const mSession = p.match(/^\/sessions\/([A-Za-z0-9_-]{1,64})(\/messages|\/abort)?$/);
    const mTools = p.match(/^\/sessions\/([A-Za-z0-9_-]{1,64})\/tools\/call$/);
    const mAppr = p.match(/^\/sessions\/([A-Za-z0-9_-]{1,64})\/approvals$/);
    const mUndo = p.match(/^\/sessions\/([A-Za-z0-9_-]{1,64})\/undo$/);
    const mMode = p.match(/^\/sessions\/([A-Za-z0-9_-]{1,64})\/mode$/);

    const toolRoot = (projectRoot) => {
      // R1 : pas de projet ouvert -> refus nomme, avec la marche a suivre.
      if (!projectRoot || typeof projectRoot !== 'string') {
        return { ok: false, code: 'no_project',
          error: 'Aucun projet ouvert : ouvrez un dossier de projet (Fichier > Ouvrir un dossier), puis relancez. Rien n a ete modifie.' };
      }
      try {
        const st = require('fs').statSync(projectRoot);
        if (!st.isDirectory()) {
          return { ok: false, code: 'bad_project',
            error: 'Le dossier du projet n est pas un dossier : ' + String(projectRoot).slice(0, 200) + '. Rien n a ete modifie.' };
        }
        let real = projectRoot;
        try { real = require('fs').realpathSync(projectRoot); } catch (_) {}
        return { ok: true, root: real };
      } catch (_) {
        // R1 : le dossier a disparu (ou n est pas lisible) : on le dit, et on
        // ne travaille jamais ailleurs.
        return { ok: false, code: 'bad_project',
          error: 'Le dossier du projet n existe plus sur le disque : ' + String(projectRoot).slice(0, 200) + '. Rien n a ete modifie.' };
      }
    };
    const rulesFor = (sessionId, root) => {
      if (!sessionRules.has(sessionId)) sessionRules.set(sessionId, new Set());
      return { session: sessionRules.get(sessionId), project: permMod.loadProjectRules(home, root).rules };
    };

    const route = async () => {
      // -- health (auth required, like everything else) ---------------------
      if (req.method === 'GET' && p === '/health') {
        sendJson(res, 200, { ok: true, version: ver, uptimeSec: Math.floor((Date.now() - bootAt) / 1000), sessions: store.count(), provider: publicProvider(provider), providerIssue });
        done(200); return;
      }
      // -- tools / permissions / providers ----------------------------------
      if (req.method === 'GET' && p === '/tools') {
        const list = registry.listTools().map((t) => ({ name: t.name, description: t.description, danger: t.danger, mutating: !!(toolMod.TOOLS[t.name] && toolMod.TOOLS[t.name].mutating) }));
        sendJson(res, 200, { tools: list }); done(200); return;
      }
      if (req.method === 'GET' && p === '/permissions') {
        sendJson(res, 200, { mode: 'ask-mutating', readonly: permMod.READONLY_AUTO, mutating: permMod.MUTATING_ASK, denyList: permMod.denyIds(), p8: toolMod.p8Available(), l2: toolMod.l2status() });
        done(200); return;
      }
      if (req.method === 'GET' && p === '/providers') { sendJson(res, 200, { providers: [publicProvider(provider)], issue: providerIssue }); done(200); return; }

      // R23-4 : le bouton Profil lit LA MEME source que l agent. Avant, il
      // ouvrait un fichier de son cote et affichait "fichier introuvable"
      // pendant que l agent, lui, avait bien un profil et sa raison.
      if (req.method === 'GET' && p === '/profile') {
        let corps = null;
        try {
          const m = contexteMateriel(provider && provider.cfg ? provider.cfg : provider); // R23-4: meme source que l agent
          const pr = (m && m.profil) || null;
          corps = {
            profile: pr ? pr.id : null,
            libelle: pr ? pr.libelle : 'profil indeterminable',
            raison: pr ? pr.raison : 'profil non calcule',
            source: pr ? pr.source : 'aucune',
            avertissement: pr ? pr.avertissement : null,
            fenetre_sure: pr ? pr.fenetre_sure : null,
            budget_prompt_pct: pr ? pr.budget_prompt_pct : null,
            protocole: pr ? pr.protocole : null,
            ligne: (m && m.profilLine) || null,
            fichier: (() => { try { return profilesMod.FILE; } catch (_) { return null; } })(),
            fichier_lu: (() => { try { profilesMod.load(); return true; } catch (_) { return false; } })(),
            model: (m && m.model) || null,
            hardware: (m && m.hardwareLine) || null,
            recommandation: (m && m.recommandationLine) || null,
          };
        } catch (e) {
          corps = { profile: null, libelle: 'profil indeterminable',
            raison: 'lecture du profil impossible : ' + String((e && e.message) || e).slice(0, 160),
            source: 'aucune', fichier_lu: false };
        }
        sendJson(res, 200, corps); done(200); return;
      }
      // -- E2-1 : materiel, profil choisi et sa raison, modele recommande ----
      // Lecture seule, aucune sonde reseau ici (la sonde du fournisseur est un
      // acte explicite : POST /provider/probe).
      if (req.method === 'GET' && p === '/materiel') {
        const ctx = contexteMateriel(provider);
        sendJson(res, 200, {
          materiel: ctx.hardware,
          materielTexte: ctx.hardwareLine,
          profil: ctx.profil,
          profilTexte: ctx.profilLine,
          modele: ctx.model,
          recommandation: ctx.recommandation,
          recommandationTexte: ctx.recommandationLine,
        });
        done(200); return;
      }
      // -- E2-1 : test de connexion + sonde de capacite du fournisseur --------
      // Corps : { baseUrl, model, apiKey?, timeoutMs?, apiKeyRef? }
      // La cle n'est jamais renvoyee ni journalisee. Rien n'est active ici :
      // la sonde ne fait qu'un GET /v1/models et UN appel de chat court.
      if (req.method === 'POST' && p === '/provider/probe') {
        const body = await readBody(req);
        const cfg = { baseUrl: body.baseUrl, model: body.model, type: 'externe',
          timeoutMs: body.timeoutMs, enabled: body.enabled === true };
        if (!cfg.apiKey && body.apiKeyRef) {
          try { cfg.apiKey = keyringMod.getSecret(String(body.apiKeyRef)); } catch (_) { cfg.apiKey = null; }
        }
        if (body.apiKey) cfg.apiKey = String(body.apiKey);
        const r = await probeMod.chooseProtocol(cfg, { timeoutMs: body.timeoutMs });
        // La profondeur du choix (profil externe) suit la sonde, jamais l'inverse.
        if (log) {
          try {
            log.info('sonde fournisseur', { host: cfg.baseUrl ? String(cfg.baseUrl).slice(0, 80) : '',
              protocole: r.protocole, natifs: r.sonde ? r.sonde.outilsNatifs : null,
              ms: r.sonde ? r.sonde.ms : null }, corr);
          } catch (_) {}
        }
        sendJson(res, r.ok ? 200 : 502, r); done(r.ok ? 200 : 502); return;
      }
      // -- E2-2 : un tour GUIDE, avec le fournisseur configure ---------------
      // Corps : { task, root, mode, approve, maxCycles, profilId }
      // Le moteur pose la question etroite, applique les blocs (edition fiable),
      // lance la verification du projet (2 cycles max) et rend un rapport
      // honnete + les MESURES (tokens estimes du prompt, durees, empreinte).
      if (req.method === 'POST' && p === '/guided') {
        const body = await readBody(req);
        const root = String(body.root || '');
        const okRoot = (() => {
          try { return require('fs').statSync(root).isDirectory(); } catch (_) { return false; }
        })();
        if (!okRoot) { sendJson(res, 400, { error: 'dossier de projet invalide.' }); done(400); return; }
        if (!provider) { sendJson(res, 503, { error: 'provider non configure (SUDO_AGENT_PROVIDER absent).' }); done(503); return; }
        try {
          const r = await guidedTurnMod.guidedTurn({
            chat: async (o2) => chatOnce(provider, { model: (provider && provider.model) || '',
              messages: o2.messages, temperature: o2.temperature, maxTokens: o2.maxTokens }),
            task: String(body.task || '').slice(0, 1200),
            root: root,
            mode: body.mode === 'fichier' ? 'fichier' : (body.mode === 'edition' ? 'edition' : 'mixte'),
            approve: body.approve === true,
            profilId: body.profilId || (contexteMateriel(provider).profil || {}).id,
            maxCycles: body.maxCycles === 1 ? 1 : 2,
            verifier: body.verifier !== false,
            delaiMs: Number(body.delaiMs) || undefined,
          });
          if (log) {
            try {
              log.info('tour guide', { ecrits: r.application.ecrits, verdict: r.bilan.verdict,
                verification: r.verification ? r.verification.verdict : 'aucune',
                tokensPrompt: r.mesure.prompt.tokensEstimes, prefixe: r.mesure.prefixe,
                ms1: r.mesure.dureePremierTourMs, ms2: r.mesure.dureeSecondTourMs }, corr);
            } catch (_) {}
          }
          sendJson(res, 200, r); done(200); return;
        } catch (e) {
          sendJson(res, 500, { error: String((e && e.message) || e).slice(0, 300) });
          done(500); return;
        }
      }
      // -- E3-1 : CHANTIER (gros prompt) -------------------------------------
      // POST /chantier            { cahier, projectRoot, valider } -> plan ou execution
      // POST /chantier/{id}/continuer  { projectRoot }               -> reprise "continu"
      // GET  /chantier/{id}?projectRoot=...                          -> registre + rapport
      if (req.method === 'POST' && p === '/chantier') {
        const body = await readBody(req);
        const r = toolRoot(body.projectRoot);
        if (!r.ok) { sendJson(res, 400, { error: r.error }); done(400); return; }
        if (!provider) { sendJson(res, 503, { error: 'provider non configure.' }); done(503); return; }
        const analyse = cahierMod.analyser(String(body.cahier || ''));
        if (analyse.bloque && !body.typeForce) {
          sendJson(res, 200, { bloque: true, analyse: analyse, ambiguites: analyse.ambiguites,
            question: require('./guided').choixNumerotes(analyse.ambiguites[0].question, analyse.ambiguites[0].options) });
          done(200); return;
        }
        try {
          const sortie = await chantierMod.executer({
            root: r.root, analyse: analyse, id: body.id || undefined,
            valider: body.valider === 'Modifier' ? 'Modifier' : 'Lancer',
            chat: async (o2) => chatOnce(provider, { model: (provider && provider.model) || '',
              messages: o2.messages, temperature: o2.temperature, maxTokens: o2.maxTokens }),
            nCtx: body.nCtx || 4096,
            mesures: body.mesures || null,
            jalons: body.jalons !== false,
          });
          sendJson(res, 200, sortie); done(200); return;
        } catch (e) {
          sendJson(res, 500, { error: String((e && e.message) || e).slice(0, 300) }); done(500); return;
        }
      }
      const mChantier = p.match(/^\/chantier\/([A-Za-z0-9_-]{1,80})(\/continuer)?$/);
      if (mChantier && mChantier[2] === '/continuer' && req.method === 'POST') {
        const body = await readBody(req);
        const r = toolRoot(body.projectRoot);
        if (!r.ok) { sendJson(res, 400, { error: r.error }); done(400); return; }
        if (!provider) { sendJson(res, 503, { error: 'provider non configure.' }); done(503); return; }
        try {
          const sortie = await chantierMod.reprendre(r.root, mChantier[1], {
            chat: async (o2) => chatOnce(provider, { model: (provider && provider.model) || '',
              messages: o2.messages, temperature: o2.temperature, maxTokens: o2.maxTokens }),
            nCtx: body.nCtx || 4096, mesures: body.mesures || null, jalons: body.jalons !== false,
          });
          sendJson(res, 200, sortie); done(200); return;
        } catch (e) {
          sendJson(res, 500, { error: String((e && e.message) || e).slice(0, 300) }); done(500); return;
        }
      }
      if (mChantier && !mChantier[2] && req.method === 'GET') {
        const q = new URL(req.url, 'http://x').searchParams;
        const r = toolRoot(q.get('projectRoot'));
        if (!r.ok) { sendJson(res, 400, { error: r.error }); done(400); return; }
        const etat = chantierMod.charger(r.root, mChantier[1]);
        if (!etat) { sendJson(res, 404, { error: 'chantier introuvable.' }); done(404); return; }
        sendJson(res, 200, { statut: etat.statut, plan: etat.plan, fichiers: etat.fichiers,
          exigences: etat.exigences, jalons: etat.jalons, rapport: chantierMod.rapportFinal(etat) });
        done(200); return;
      }
      // -- sessions ----------------------------------------------------------
      if (req.method === 'POST' && p === '/sessions') {
        const body = await readBody(req);
        const s = store.create({ title: body.title, projectRoot: body.projectRoot });
        if (log) { try { log.info('session create', { session: s.id, titleChars: s.title.length }, corr); } catch (_) {} }
        sendJson(res, 201, s); done(201); return;
      }
      if (req.method === 'GET' && p === '/sessions') { sendJson(res, 200, { sessions: store.list() }); done(200); return; }
      if (mSession && !mSession[2] && req.method === 'GET') {
        const s = store.get(mSession[1]);
        if (!s) { sendJson(res, 404, { error: 'session introuvable.' }); done(404); return; }
        sendJson(res, 200, s); done(200); return;
      }
      if (mSession && !mSession[2] && req.method === 'DELETE') {
        const ok = store.remove(mSession[1]);
        if (!ok) { sendJson(res, 404, { error: 'session introuvable.' }); done(404); return; }
        if (log) { try { log.info('session delete', { session: mSession[1] }, corr); } catch (_) {} }
        sendJson(res, 200, { removed: true }); done(200); return;
      }
      // -- mode (P26-a: build|plan) -------------------------------------------
      if (mMode && req.method === 'POST') {
        const s = store.get(mMode[1]);
        if (!s) { sendJson(res, 404, { error: 'session introuvable.' }); done(404); return; }
        if (runs.has(mMode[1])) { sendJson(res, 409, { error: 'un tour est deja en cours sur cette session.' }); done(409); return; }
        const body = await readBody(req);
        const m = modesMod.setMode(store, mMode[1], body.mode);
        if (m === null) { sendJson(res, 400, { error: 'mode invalide (build|plan).' }); done(400); return; }
        if (log) { try { log.info('session mode', { session: mMode[1], mode: m }, corr); } catch (_) {} }
        sendJson(res, 200, { mode: m }); done(200); return;
      }
      // -- abort ---------------------------------------------------------------
      if (mSession && mSession[2] === '/abort' && req.method === 'POST') {
        const s = store.get(mSession[1]);
        if (!s) { sendJson(res, 404, { error: 'session introuvable.' }); done(404); return; }
        const aborted = abortRun(runs, mSession[1]);
        sendJson(res, 200, { aborted }); done(200); return;
      }
      // -- messages (SSE) --------------------------------------------------------
      if (mSession && mSession[2] === '/messages' && req.method === 'POST') {
        const id = mSession[1];
        const s = store.get(id);
        if (!s) { sendJson(res, 404, { error: 'session introuvable.' }); done(404); return; }
        const body = await readBody(req);
        const prompt = body.prompt;
        if (typeof prompt !== 'string' || !prompt.trim()) { sendJson(res, 400, { error: 'prompt vide.' }); done(400); return; }
        if (runs.has(id)) { sendJson(res, 409, { error: 'un tour est deja en cours sur cette session.' }); done(409); return; }
        if (!provider) { sendJson(res, 503, { code: 'bad_config', error: providerIssue || 'provider non configure.' }); done(503); return; }
        // Pre-check BEFORE opening the stream: empty model list / bad
        // config => immediate clear JSON error (<5s), never fake success.
        // P48(4): an OFFLINE local runtime instead opens the stream and
        // waits (<=60s, "Runtime restarting, attempt n/5" events) for the
        // supervised restart, then resumes the turn transparently.
        let pre = null;
        // R23-5 : "1+1" et "2+298" se calculent SANS modele. Exiger un runtime
        // vivant pour ca faisait partir le flux en attente du runtime, puis en
        // erreur, avant meme d atteindre le calcul : rien ne s affichait.
        let sansModele = false;
        try { sansModele = require('./calc').isCalc(String(prompt || '')); } catch (_) { sansModele = false; }
        if (sansModele) {
          pre = { ok: true, code: 'ok', sansModele: true };
          if (log) { try { log.info('demande traitable sans modele : pas d attente runtime', { session: id }, corr); } catch (_) {} }
        } else {
          try { pre = await probeProvider(provider, { timeoutMs: 4000 }); }
          catch (e) { pre = { ok: false, code: 'provider_error', error: String((e && e.message) || e) }; }
        }
        // P72 : une demande LOCALE (operation de base, consigne composee,
        // "annule le run", audit sans correction) ne depend pas du fournisseur.
        // On calcule donc cette reponse AVANT de refuser le tour pour cause de
        // fournisseur : sinon un modele mal configure renvoyait 502 et le
        // chemin rapide n avait meme pas la parole.
        let rapideSansRuntime = false;
        try {
          const rapideActif = String(process.env.SUDO_P70_FASTPATH === '0' ? '0' : '1') === '1';
          const demande = String((body && body.prompt) || '');
          if (rapideActif) {
            // Une seule source : fast.isLocalOnly() (operations de base,
            // consignes composees, "annule le run").
            rapideSansRuntime = require('./p70/fast').isLocalOnly(demande);
            // L'audit est une LECTURE faite par le moteur : il ne doit pas
            // dependre du modele non plus (sauf demande de correction).
            const sp = require('./smallpath');
            const rt = require('./router');
            if (sp.isAuditIntent(demande) && !rt.wantsFix(demande)) rapideSansRuntime = true;
          }
        } catch (_) { rapideSansRuntime = false; }
        if (!pre.ok && pre.code !== 'runtime_offline' && !rapideSansRuntime) { sendJson(res, 502, { code: pre.code, error: pre.error }); done(502); return; }
        // Stream.
        res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache', Connection: 'keep-alive', 'X-Correlation-Id': corr });
        const emit = (type, obj) => {
          // P72-D19 : chaque evenement porte aussi sa phrase francaise.
          try { obj = msgFr.describeEvent(obj); } catch (_) {}
          try { res.write('event: ' + type + '\ndata: ' + JSON.stringify(obj) + '\n\n'); }
          catch (_) {}
        };
        let finished = false;
        const finish = () => { if (!finished) { finished = true; try { res.end(); } catch (_) {} done(200); } };
        req.on('close', () => { abortRun(runs, id); finish(); });
        if (!pre.ok && rapideSansRuntime) {
          if (log) { try { log.info('chemin rapide : tour lance sans attendre le runtime', { session: id }, corr); } catch (_) {} }
        } else if (!pre.ok) {
          const w = await waitForRuntime(provider, {
            // P62-B1: fenetre de TEMPS (180 s par defaut, reduite par
            // SUDO_AGENT_RUNTIME_WAIT_MS dans les tests). Un port ferme n est
            // plus un verdict immediat : le superviseur peut relancer.
            budgetMs: (Number(process.env.SUDO_AGENT_RUNTIME_WAIT_MS) > 0 ? Number(process.env.SUDO_AGENT_RUNTIME_WAIT_MS) : 180000),
            shouldAbort: () => finished,
            onProgress: (n, max, message) => emit('runtime.wait',
              { type: 'runtime.wait', attempt: n, maxAttempts: max, message }),
          });
          if (finished) return;
          if (!w.recovered || !w.probe || !w.probe.ok) {
            const code = (w.probe && w.probe.code) || pre.code || 'runtime_offline';
            const error = (w.probe && w.probe.error) || pre.error || 'Runtime local hors ligne.';
            emit('turn.error', { type: 'turn.error', code, error });
            if (log) { try { log.warn('turn error', { session: id, code }, corr); } catch (_) {} }
            finish();
            return;
          }
          pre = w.probe;
        }
        // P62-B3: le tour protege la machine contre la veille, et signale les
        // veilles qui passent quand meme (ecran verrouille, capot ferme).
        const keep = require('./powerkeep').createPowerKeep({
          log: (lvl, msg, f) => { if (log) { try { log[lvl === 'warn' ? 'warn' : 'info'](msg, f || {}, corr); } catch (_) {} } },
        });
        keep.start('tour ' + id);
        const keepTimer = setInterval(() => {
          const t = keep.tick();
          if (t.suspended) {
            emit('runtime.wait', { type: 'runtime.wait', attempt: 0, maxAttempts: 0,
              message: 'Veille detectee (' + t.seconds + ' s) : reprise automatique en cours.' });
          }
        }, 15000);
        if (keepTimer.unref) keepTimer.unref();
        try {
          await runTurn({
            store, provider, sessionId: id, prompt, corr, log, runs, preProbe: pre,
            tools: body.tools, verify: body.verify, toolsCtx: { home, pending, sessionRules, waiters },
            onEvent: (evt) => emit(evt.type, evt),
          });
        } catch (e) {
          emit('turn.error', { type: 'turn.error', code: 'internal', error: 'erreur interne.' });
          if (log) { try { log.error('turn exception', { session: id, error: maskSecrets(String((e && e.message) || e)).slice(0, 200) }, corr); } catch (_) {} }
        } finally {
          try { clearInterval(keepTimer); } catch (_) {}
          keep.stop('fin du tour ' + id);
        }
        finish();
        return;
      }
      // -- direct tool call (own series; permission-checked) ---------------------
      if (mTools && req.method === 'POST') {
        const s = store.get(mTools[1]);
        if (!s) { sendJson(res, 404, { error: 'session introuvable.' }); done(404); return; }
        if (runs.has(mTools[1])) { sendJson(res, 409, { error: 'un tour est deja en cours sur cette session.' }); done(409); return; }
        const body = await readBody(req);
        const r = toolRoot(s.projectRoot);
        if (!r.ok) { sendJson(res, 400, { code: 'bad_project', error: r.error }); done(400); return; }
        const run = { id: corr, sessionId: mTools[1], checkpointed: false, checkpointName: null, snapshot: null, calls: [], created: [], killFns: [], direct: true };
        const entry = { aborted: false, destroy: null, killFns: run.killFns, corr };
        runs.set(mTools[1], entry);
        try {
          const rr = rulesFor(mTools[1], r.root);
          const tctx = { root: r.root, sessionId: mTools[1], session: s, store, log, corr, run, home,
            sessionRules: rr.session, projectRules: rr.project, sessionKill: run.killFns, checkpoint: null };
          tctx.checkpoint = () => toolMod.ensureSeriesCheckpoint(tctx);
          const out = await toolMod.executeTool(tctx, body.tool, body.args, {});
          toolMod.saveRunSidecar(tctx);
          if (out.status === 'need-approval') {
            pending.set(out.request.id, { request: out.request, sessionId: mTools[1], fullArgs: body.args });
            sendJson(res, 200, { status: 'need-approval', request: out.request }); done(200); return;
          }
          sendJson(res, 200, out); done(200); return;
        } finally {
          if (runs.get(mTools[1]) === entry) runs.delete(mTools[1]);
        }
      }
      // -- approvals -------------------------------------------------------------
      if (mAppr && req.method === 'GET') {
        const s = store.get(mAppr[1]);
        if (!s) { sendJson(res, 404, { error: 'session introuvable.' }); done(404); return; }
        const list = [];
        for (const v of pending.values()) { if (v.sessionId === mAppr[1]) list.push(v.request); }
        sendJson(res, 200, { pending: list }); done(200); return;
      }
      if (mAppr && req.method === 'POST') {
        const s = store.get(mAppr[1]);
        if (!s) { sendJson(res, 404, { error: 'session introuvable.' }); done(404); return; }
        const body = await readBody(req);
        const decision = body.decision;
        if (['once', 'session', 'project', 'deny'].indexOf(decision) === -1) {
          sendJson(res, 400, { error: 'decision invalide (once|session|project|deny).' }); done(400); return;
        }
        const pend = pending.get(body.requestId);
        if (!pend || pend.sessionId !== mAppr[1]) { sendJson(res, 404, { code: 'unknown_request', error: 'demande inconnue.' }); done(404); return; }
        pending.delete(body.requestId);
        // P26-f: a deploy approval is ALWAYS single-use, even if the operator
        // picked session/project: no rule is ever stored for a deploy.
        let effDecision = decision;
        let deployNote = null;
        if (pend.request && pend.request.deploy === true && (decision === 'session' || decision === 'project')) {
          effDecision = 'once';
          deployNote = 'deploiement : approbation unique imposee (aucune regle memorisee).';
        }
        // R4-2d : une approbation de niveau DANGER (cible dans .git, node_modules,
        // hors du projet...) n'est JAMAIS memorisee, ni en session ni en projet :
        // usage unique, la cible reste affichee dans la demande.
        if (pend.request && pend.request.danger && (decision === 'session' || decision === 'project')) {
          effDecision = 'once';
          deployNote = 'cible dangereuse (' + pend.request.danger + ') : approbation unique, rien n est memorise.';
        }
        if (log) { try { log.info('approval decision', { session: mAppr[1], request: body.requestId, decision, effDecision, tool: pend.request.tool }, corr); } catch (_) {} }
        if (decision === 'deny') {
          // P52: a paused turn owns this request: hand the refusal over.
          const waiterD = waiters.get(body.requestId);
          if (waiterD) { try { waiterD.resolve({ decision: 'deny' }); } catch (_) {} try { waiters.delete(body.requestId); } catch (_) {} }
          sendJson(res, 200, { status: 'denied', reason: 'refuse par l\'operateur.' }); done(200); return;
        }
        const r = toolRoot(s.projectRoot);
        if (!r.ok) { sendJson(res, 400, { code: 'bad_project', error: r.error }); done(400); return; }
        const rr = rulesFor(mAppr[1], r.root);
        const key = permMod.ruleKey(pend.request.tool, pend.request.pattern);
        if (effDecision === 'session') rr.session.add(key);
        if (effDecision === 'project') {
          try { permMod.saveProjectRule(home, r.root, pend.request.tool, pend.request.pattern); } catch (e) {
            sendJson(res, 500, { error: 'regle de projet non enregistree.' }); done(500); return;
          }
          rr.project.add(key);
        }
        // P52: a paused turn owns this request: the TURN re-executes
        // (single execution, streamed). Rules above still apply next.
        // No waiter = legacy direct-tool approval (executed here).
        const waiter = waiters.get(body.requestId);
        if (waiter) {
          try { waiter.resolve({ decision: effDecision }); } catch (_) {}
          try { waiters.delete(body.requestId); } catch (_) {}
          sendJson(res, 200, { status: 'accepted', note: deployNote }); done(200); return;
        }
        const run = { id: corr, sessionId: mAppr[1], checkpointed: false, checkpointName: null, snapshot: null, calls: [], created: [], killFns: [], direct: true };
        const tctx = { root: r.root, sessionId: mAppr[1], session: s, store, log, corr, run, home,
          sessionRules: rr.session, projectRules: rr.project, sessionKill: [], checkpoint: null };
        tctx.checkpoint = () => toolMod.ensureSeriesCheckpoint(tctx);
        const args = (pend.fullArgs && typeof pend.fullArgs === 'object' ? pend.fullArgs : null) || pend.request.args || {};
        const out = await toolMod.executeTool(tctx, pend.request.tool, args, { preApproved: true });
        toolMod.saveRunSidecar(tctx);
        if (out.status === 'need-approval') {
          sendJson(res, 200, { status: 'denied', reason: 'approbation insuffisante (etat modifie).' }); done(200); return;
        }
        if (out.status === 'done') { sendJson(res, 200, { status: 'executed', call: out.call, note: deployNote }); done(200); return; }
        sendJson(res, 200, out); done(200); return;
      }
      // -- undo --------------------------------------------------------------------
      if (mUndo && req.method === 'POST') {
        const s = store.get(mUndo[1]);
        if (!s) { sendJson(res, 404, { error: 'session introuvable.' }); done(404); return; }
        if (runs.has(mUndo[1])) { sendJson(res, 409, { error: 'un tour est deja en cours sur cette session.' }); done(409); return; }
        const body = await readBody(req);
        const scope = body.scope || 'last';
        if (scope !== 'last' && scope !== 'session') { sendJson(res, 400, { error: 'scope invalide (last|session).' }); done(400); return; }
        const r = toolRoot(s.projectRoot);
        if (!r.ok) { sendJson(res, 400, { code: 'bad_project', error: r.error }); done(400); return; }
        const snaps = ckptMod.listSnapshots(home, mUndo[1]).filter((n) => n.slice(-4) !== '.run').sort();
        if (!snaps.length) { sendJson(res, 200, { scope, restored: [], deleted: [], unverified: [], errors: [], verified: true, note: 'aucun instantane.' }); done(200); return; }
        const target = scope === 'session' ? snaps[0] : snaps[snaps.length - 1];
        let snap = null;
        try { snap = ckptMod.loadSnapshot(home, mUndo[1], target); }
        catch (_) { sendJson(res, 500, { error: 'instantane illisible.' }); done(500); return; }
        let created = [];
        try { const side = ckptMod.loadSnapshot(home, mUndo[1], target + '.run'); if (side && Array.isArray(side.created)) created = side.created; } catch (_) {}
        const result = ckptMod.restoreSnapshot(r.root, snap, { created });
        const verified = result.errors.length === 0 && result.unverified.length === 0 && result.restored.every((x) => x.ok);
        // Undo-stack semantics: a VERIFIED undo consumes history (pop last, or
        // clear all after a session revert). Unverified restores keep history.
        let popped = 0;
        if (verified) {
          try {
            const fs = require('fs');
            const path = require('path');
            const dir = ckptMod.sessionDir(home, mUndo[1]);
            const victims = scope === 'session' ? snaps : [target];
            for (const v of victims) {
              for (const f of [v + '.json', v + '.run.json']) {
                try { fs.unlinkSync(path.join(dir, f)); popped += 1; } catch (_) {}
              }
            }
          } catch (_) {}
        }
        if (log) { try { log.info('undo', { session: mUndo[1], scope, snapshot: target, restored: result.restored.length, deleted: result.deleted.length, verified, popped }, corr); } catch (_) {} }
        sendJson(res, 200, Object.assign({ scope, snapshot: target, verified, popped }, result)); done(200); return;
      }
      // -- MCP servers + keyring (P50-1) ---------------------------------------
      const mMcpSrv = p.match(/^\/mcp\/servers\/([A-Za-z0-9_-]{1,64})(\/test)?$/);
      if (req.method === 'GET' && p === '/mcp/servers') {
        const servers = mcpMod.loadConfig(home);
        const policy = mcpMod.loadPolicy(home);
        const list = Object.keys(servers).sort().map((n) => mcpMod.describeServer(n, servers[n] || {}, policy));
        sendJson(res, 200, { servers: list }); done(200); return;
      }
      if (req.method === 'POST' && p === '/mcp/servers') {
        const body = await readBody(req);
        const verr = mcpMod.validateServerConfig(body.name, body);
        if (verr) { sendJson(res, 400, { error: verr }); done(400); return; }
        const transport = body.transport || (body.url ? 'http' : 'stdio');
        const entry = transport === 'http'
          ? { url: String(body.url), headers: body.headers || undefined, tokenTarget: body.tokenTarget || undefined, timeoutMs: body.timeoutMs || undefined }
          : { command: String(body.command), args: body.args || undefined, cwd: body.cwd || undefined, env: body.env || undefined };
        for (const k of Object.keys(entry)) { if (entry[k] === undefined) delete entry[k]; }
        const servers = mcpMod.loadConfig(home);
        servers[String(body.name)] = entry;
        try { mcpMod.saveConfig(home, servers); }
        catch (e) { sendJson(res, 500, { error: 'ecriture configuration impossible.' }); done(500); return; }
        if (log) { try { log.info('mcp server add', { server: String(body.name), transport }, corr); } catch (_) {} }
        sendJson(res, 201, { server: mcpMod.describeServer(String(body.name), entry, mcpMod.loadPolicy(home)) }); done(201); return;
      }
      if (mMcpSrv && !mMcpSrv[2] && req.method === 'DELETE') {
        const servers = mcpMod.loadConfig(home);
        if (!servers[mMcpSrv[1]]) { sendJson(res, 404, { error: 'serveur MCP inconnu.' }); done(404); return; }
        delete servers[mMcpSrv[1]];
        try { mcpMod.saveConfig(home, servers); }
        catch (e) { sendJson(res, 500, { error: 'ecriture configuration impossible.' }); done(500); return; }
        if (log) { try { log.info('mcp server delete', { server: mMcpSrv[1] }, corr); } catch (_) {} }
        sendJson(res, 200, { removed: true }); done(200); return;
      }
      if (mMcpSrv && mMcpSrv[2] === '/test' && req.method === 'POST') {
        const servers = mcpMod.loadConfig(home);
        if (!servers[mMcpSrv[1]]) { sendJson(res, 404, { error: 'serveur MCP inconnu.' }); done(404); return; }
        const j = (m) => { if (log) { try { log.info('mcp', { msg: String(m).slice(0, 300) }, corr); } catch (_) {} } };
        try {
          const r = await mcpMod.testServer(home, mMcpSrv[1], j);
          sendJson(res, 200, r); done(200); return;
        } catch (e) {
          const code = (e && e.code) || 'mcp_error';
          sendJson(res, 502, { ok: false, code, error: String((e && e.message) || e).slice(0, 300) }); done(502); return;
        }
      }
      if (req.method === 'GET' && p === '/keyring/status') {
        const a = keyringMod.available();
        sendJson(res, 200, { available: !!a.ok, platform: process.platform, detail: a.ok ? undefined : String(a.error || '').slice(0, 200) }); done(200); return;
      }
      if (req.method === 'POST' && p === '/keyring/secret') {
        const body = await readBody(req);
        const r = await keyringMod.setSecret(body.target, body.secret);
        if (!r.ok) { sendJson(res, 400, { error: r.error }); done(400); return; }
        // Journal: target name only. The secret value is never logged.
        if (log) { try { log.info('keyring set', { target: String(body.target).slice(0, 160) }, corr); } catch (_) {} }
        sendJson(res, 200, { stored: true, target: String(body.target) }); done(200); return;
      }
      if (req.method === 'DELETE' && p === '/keyring/secret') {
        const body = await readBody(req);
        const r = await keyringMod.deleteSecret(body.target);
        if (!r.ok) { sendJson(res, 400, { error: r.error }); done(400); return; }
        if (log) { try { log.info('keyring delete', { target: String(body.target).slice(0, 160) }, corr); } catch (_) {} }
        sendJson(res, 200, { removed: true }); done(200); return;
      }
      // -- skills (P50-2) ------------------------------------------------------
      const mSkillDel = p.match(/^\/skills\/([A-Za-z0-9_-]{1,64})$/);
      const mStageDel = p.match(/^\/skills\/staged\/([0-9a-f]{16})$/);
      if (req.method === 'GET' && p === '/skills') {
        const qRoot = url.searchParams.get('projectRoot');
        let root = null;
        if (qRoot) {
          const tr = toolRoot(qRoot);
          if (!tr.ok) { sendJson(res, 400, { code: 'bad_project', error: tr.error }); done(400); return; }
          root = tr.root;
        }
        sendJson(res, 200, { skills: skillsMod.listSkills(home, root), staged: skillsMod.listStaged(home) }); done(200); return;
      }
      if (req.method === 'POST' && p === '/skills/preview') {
        const body = await readBody(req);
        const r = await skillsMod.previewImport(home, body.source);
        if (!r.ok) { sendJson(res, 400, { code: r.code, error: r.error }); done(400); return; }
        if (log) { try { log.info('skill preview', { name: r.name, files: r.files.length }, corr); } catch (_) {} }
        sendJson(res, 200, r); done(200); return;
      }
      if (req.method === 'POST' && p === '/skills/activate') {
        const body = await readBody(req);
        let root = null;
        if (body.scope === 'project') {
          const tr = toolRoot(body.projectRoot);
          if (!tr.ok) { sendJson(res, 400, { code: 'bad_project', error: tr.error }); done(400); return; }
          root = tr.root;
        }
        const r = skillsMod.activateStaged(home, root, body.stagingId, body.scope, body.name);
        if (!r.ok) { sendJson(res, 400, { error: r.error }); done(400); return; }
        if (log) { try { log.info('skill activate', { scope: r.scope, name: r.name }, corr); } catch (_) {} }
        sendJson(res, 201, r); done(201); return;
      }
      if (mStageDel && req.method === 'DELETE') {
        skillsMod.discardStaged(home, mStageDel[1]);
        sendJson(res, 200, { removed: true }); done(200); return;
      }
      if (req.method === 'POST' && p === '/skills/active') {
        const body = await readBody(req);
        let root = null;
        if (body.scope === 'project') {
          const tr = toolRoot(body.projectRoot);
          if (!tr.ok) { sendJson(res, 400, { code: 'bad_project', error: tr.error }); done(400); return; }
          root = tr.root;
        }
        const r = skillsMod.setActive(home, root, body.scope, body.name, body.active !== false);
        if (!r.ok) { sendJson(res, 400, { error: r.error }); done(400); return; }
        sendJson(res, 200, r); done(200); return;
      }
      if (mSkillDel && req.method === 'DELETE') {
        const body = await readBody(req);
        let root = null;
        if (body.scope === 'project') {
          const tr = toolRoot(body.projectRoot);
          if (!tr.ok) { sendJson(res, 400, { code: 'bad_project', error: tr.error }); done(400); return; }
          root = tr.root;
        }
        const r = skillsMod.deleteSkill(home, root, body.scope, mSkillDel[1]);
        if (!r.ok) { sendJson(res, 400, { error: r.error }); done(400); return; }
        if (log) { try { log.info('skill delete', { scope: body.scope, name: mSkillDel[1] }, corr); } catch (_) {} }
        sendJson(res, 200, r); done(200); return;
      }
      // -- P54: Agent Extensions (MCP extra + commands + agents + rules) -------
      const qRootOf = () => {
        const q = url.searchParams.get('projectRoot');
        if (!q) return { ok: true, root: null };
        const tr = toolRoot(q);
        return tr.ok ? { ok: true, root: tr.root } : { ok: false, error: tr.error };
      };
      // P57(7): resume pour l'en-tete du panneau : "N MCP, N skills actifs".
      // P56-4: etat des projets sur disque (reprise). Lecture seule: le
      // demarrage/l'arret passent par la conversation ("lancer", bouton
      // Reprendre, bouton Arreter), donc aucun second chemin d'execution.
      if (req.method === 'GET' && p === '/jobs') {
        const qS = (req.url && /[?&]session=([A-Za-z0-9_-]{1,64})/.exec(req.url)) || null;
        let rootJ = null;
        if (qS) { const se = store.get(qS[1]); rootJ = se ? se.projectRoot : null; }
        if (!rootJ) { sendJson(res, 200, { jobs: [], resumable: null }); done(200); return; }
        let jobs = [];
        let resumable = null;
        try {
          jobs = jobMod.list(rootJ);
          resumable = jobMod.resumable(rootJ);
        } catch (_) { jobs = []; }
        sendJson(res, 200, { jobs, resumable }); done(200); return;
      }
      if (req.method === 'GET' && /^\/jobs\/[A-Za-z0-9_-]{1,80}$/.test(p)) {
        const idJ = p.split('/')[2];
        const qS2 = (req.url && /[?&]session=([A-Za-z0-9_-]{1,64})/.exec(req.url)) || null;
        let rootJ2 = null;
        if (qS2) { const se = store.get(qS2[1]); rootJ2 = se ? se.projectRoot : null; }
        const st = rootJ2 ? jobMod.load(rootJ2, idJ) : null;
        if (!st) { sendJson(res, 404, { error: 'projet inconnu.' }); done(404); return; }
        sendJson(res, 200, { job: {
          id: st.id, title: st.title, status: st.status, runs: st.runs,
          steps: st.steps.map((x) => ({ i: x.i, text: x.text, reqs: x.reqs, status: x.status,
            attempts: x.attempts, calls: x.calls, ms: x.ms, detail: x.detail, files: x.files, test: x.test, model: x.model })),
          coverage: jobMod.coverageTable(st),
          budgets: st.budgets, journal: st.journal.slice(-60),
        } });
        done(200); return;
      }
      if (req.method === 'GET' && /^\/jobs\/[A-Za-z0-9_-]{1,80}\/coverage$/.test(p)) {
        const idC = p.split('/')[2];
        const qS3 = (req.url && /[?&]session=([A-Za-z0-9_-]{1,64})/.exec(req.url)) || null;
        let rootJ3 = null;
        if (qS3) { const se = store.get(qS3[1]); rootJ3 = se ? se.projectRoot : null; }
        const st3 = rootJ3 ? jobMod.load(rootJ3, idC) : null;
        if (!st3) { sendJson(res, 404, { error: 'projet inconnu.' }); done(404); return; }
        sendJson(res, 200, { coverage: jobMod.coverageTable(st3), text: jobMod.coverageText(st3) });
        done(200); return;
      }
      if (req.method === 'GET' && p === '/extensions/summary') {
        let out = null;
        try {
          const qRoot = (req.url && /[?&]session=([A-Za-z0-9_-]{1,64})/.exec(req.url)) || null;
          let rootS = null;
          if (qRoot) { const se = store.get(qRoot[1]); rootS = se ? se.projectRoot : null; }
          out = extMod.summary(home, rootS);
        } catch (e) {
          sendJson(res, 500, { error: 'resume indisponible.' }); done(500); return;
        }
        sendJson(res, 200, out); done(200); return;
      }
      // P57(2): inventaire detaille (memes donnees que le modele, sans secret).
      if (req.method === 'GET' && p === '/extensions/registry') {
        let inv = null;
        try {
          const mSess = /[?&]session=([A-Za-z0-9_-]{1,64})/.exec(req.url || '');
          let rootR = null;
          if (mSess) { const se = store.get(mSess[1]); rootR = se ? se.projectRoot : null; }
          inv = extMod.inventory(home, rootR);
          const q = /[?&]q=([^&]{1,200})/.exec(req.url || '');
          if (q) inv.suggestions = extMod.suggest(home, rootR, decodeURIComponent(q[1]), 5);
        } catch (e) { sendJson(res, 500, { error: 'inventaire indisponible.' }); done(500); return; }
        sendJson(res, 200, inv); done(200); return;
      }
      // P57(6): journal d'audit des appels d'extension (masque, lecture seule).
      if (req.method === 'GET' && p === '/extensions/audit') {
        const lim = /[?&]limit=(\d{1,3})/.exec(req.url || '');
        sendJson(res, 200, { entries: extMod.readAudit(home, lim ? parseInt(lim[1], 10) : 50) }); done(200); return;
      }
      if (req.method === 'GET' && p === '/extensions/mcp/presets') {
        sendJson(res, 200, { presets: mcpMod.presets() }); done(200); return;
      }
      if (req.method === 'GET' && p === '/extensions/mcp/tools') {
        const servers0 = mcpMod.loadConfig(home);
        const policy0 = mcpMod.loadPolicy(home);
        const st0 = mcpMod.readToolsState(home);
        const out = {};
        for (const n of Object.keys(servers0)) {
          out[n] = {
            enabled: mcpMod.isEnabled(servers0[n]),
            // Keyring ENTRY NAME only (used by the page to open the masked
            // input): never a token value.
            tokenTarget: servers0[n].tokenTarget ? String(servers0[n].tokenTarget).slice(0, 160) : '',
            allowed: policy0[n] === '*' ? ['*'] : (Array.isArray(policy0[n]) ? policy0[n].slice(0, 100) : []),
            expose: mcpMod.exposedTools(home, n),
            decisions: (st0.servers && st0.servers[n]) ? st0.servers[n] : {},
          };
        }
        sendJson(res, 200, { servers: out }); done(200); return;
      }
      if (req.method === 'POST' && p === '/extensions/mcp/tools') {
        const body = await readBody(req);
        const server = String(body.server || '');
        if (body.expose !== undefined) {
          const r = mcpMod.setExposed(home, server, body.expose);
          if (!r.ok) { sendJson(res, 400, { error: r.error }); done(400); return; }
        }
        if (body.tool && body.decision) {
          const r2 = mcpMod.setToolDecision(home, server, String(body.tool), String(body.decision));
          if (!r2.ok) { sendJson(res, 400, { error: r2.error }); done(400); return; }
        }
        if (log) { try { log.info('mcp tools maj', { server, exposed: Array.isArray(body.expose) ? body.expose.length : -1 }, corr); } catch (_) {} }
        sendJson(res, 200, { ok: true, expose: mcpMod.exposedTools(home, server) }); done(200); return;
      }
      if (mMcpSrv && !mMcpSrv[2] && req.method === 'POST') {
        const body = await readBody(req);
        if (body.enabled === undefined) { sendJson(res, 400, { error: 'enabled (booleen) requis.' }); done(400); return; }
        const r3 = mcpMod.setEnabled(home, mMcpSrv[1], body.enabled !== false);
        if (!r3.ok) { sendJson(res, 404, { error: r3.error }); done(404); return; }
        if (log) { try { log.info('mcp serveur etat', { server: mMcpSrv[1], enabled: r3.enabled }, corr); } catch (_) {} }
        sendJson(res, 200, r3); done(200); return;
      }
      if (req.method === 'GET' && p === '/extensions/mcp/export') {
        sendJson(res, 200, mcpMod.toMcpServersJson(home)); done(200); return;
      }
      if (req.method === 'POST' && p === '/extensions/mcp/import') {
        const body = await readBody(req);
        const r4 = mcpMod.importMcpServersJson(home, body);
        if (!r4.ok) { sendJson(res, 400, r4); done(400); return; }
        if (log) { try { log.info('mcp import', { added: r4.added.length, refused: r4.refused.length }, corr); } catch (_) {} }
        sendJson(res, 200, r4); done(200); return;
      }
      const mCmd = p.match(/^\/extensions\/commands\/([A-Za-z0-9_-]{1,64})$/);
      if (req.method === 'GET' && p === '/extensions/commands') {
        const qr = qRootOf();
        if (!qr.ok) { sendJson(res, 400, { error: qr.error }); done(400); return; }
        sendJson(res, 200, { commands: commandsMod.listCommands(home, qr.root) }); done(200); return;
      }
      if (req.method === 'POST' && p === '/extensions/commands') {
        const body = await readBody(req);
        const qr = qRootOf();
        if (!qr.ok) { sendJson(res, 400, { error: qr.error }); done(400); return; }
        const r5 = commandsMod.saveCommand(home, qr.root, body.scope || 'global', String(body.name || ''),
          body.description, body.template, body.args);
        if (!r5.ok) { sendJson(res, 400, { error: r5.error }); done(400); return; }
        if (log) { try { log.info('commande enregistree', { scope: r5.scope, name: r5.name }, corr); } catch (_) {} }
        sendJson(res, 201, r5); done(201); return;
      }
      if (mCmd && req.method === 'GET') {
        const qr = qRootOf();
        if (!qr.ok) { sendJson(res, 400, { error: qr.error }); done(400); return; }
        const all = commandsMod.listCommands(home, qr.root).filter((c) => c.name === mCmd[1]);
        if (!all.length) { sendJson(res, 404, { error: 'commande introuvable.' }); done(404); return; }
        const argList = (url.searchParams.get('args') || '').split(/\s+/).filter(Boolean);
        const ex = commandsMod.expand(home, qr.root, '/' + mCmd[1] + (argList.length ? ' ' + argList.join(' ') : ''));
        sendJson(res, 200, { command: all[0], preview: ex.ok ? ex.prompt : '', missing: ex.missing || [] }); done(200); return;
      }
      if (mCmd && req.method === 'DELETE') {
        const body = await readBody(req);
        const qr = qRootOf();
        if (!qr.ok) { sendJson(res, 400, { error: qr.error }); done(400); return; }
        const r6 = commandsMod.deleteCommand(home, qr.root, body.scope || 'global', mCmd[1]);
        if (!r6.ok) { sendJson(res, 400, { error: r6.error }); done(400); return; }
        sendJson(res, 200, r6); done(200); return;
      }
      const mAgent = p.match(/^\/extensions\/agents\/([A-Za-z0-9 _%-]{1,60})$/);
      if (req.method === 'GET' && p === '/extensions/agents') {
        sendJson(res, 200, { agents: agentsMod.listAgents(home) }); done(200); return;
      }
      if (req.method === 'POST' && p === '/extensions/agents') {
        const body = await readBody(req);
        const r7 = agentsMod.saveAgent(home, body);
        if (!r7.ok) { sendJson(res, 400, { error: r7.error }); done(400); return; }
        if (log) { try { log.info('agent enregistre', { name: r7.agent.name, tools: r7.agent.tools.length }, corr); } catch (_) {} }
        sendJson(res, 201, r7); done(201); return;
      }
      if (mAgent && req.method === 'DELETE') {
        const r8 = agentsMod.deleteAgent(home, decodeURIComponent(mAgent[1]));
        if (!r8.ok) { sendJson(res, 404, { error: r8.error }); done(404); return; }
        sendJson(res, 200, r8); done(200); return;
      }
      if (req.method === 'GET' && p === '/extensions/rules') {
        const qr = qRootOf();
        if (!qr.ok) { sendJson(res, 400, { error: qr.error }); done(400); return; }
        const project = qr.root ? rulesMod.readProjectRules(qr.root) : { ok: true, exists: false, text: '' };
        sendJson(res, 200, { project, global: agentsMod.readGlobalRules(home) }); done(200); return;
      }
      if (req.method === 'POST' && p === '/extensions/rules') {
        const body = await readBody(req);
        const qr = qRootOf();
        if (!qr.ok) { sendJson(res, 400, { error: qr.error }); done(400); return; }
        if (body.scope === 'global') {
          const r9 = agentsMod.saveGlobalRules(home, body.text);
          if (!r9.ok) { sendJson(res, 400, { error: r9.error }); done(400); return; }
          if (log) { try { log.info('regles globales maj', { bytes: r9.bytes }, corr); } catch (_) {} }
          sendJson(res, 200, r9); done(200); return;
        }
        if (!qr.root) { sendJson(res, 400, { error: 'aucun projet : AGENTS.md non editable.' }); done(400); return; }
        const r10 = rulesMod.saveProjectRules(qr.root, body.text, { confirm: body.confirm === true });
        if (!r10.ok) { const code = r10.code === 'confirm_required' ? 409 : 400; sendJson(res, code, r10); done(code); return; }
        if (log) { try { log.info('AGENTS.md maj', { bytes: r10.bytes, added: r10.diff.added, removed: r10.diff.removed }, corr); } catch (_) {} }
        sendJson(res, 200, r10); done(200); return;
      }
      if (req.method === 'POST' && p === '/extensions/rules/generate') {
        const qr = qRootOf();
        if (!qr.ok || !qr.root) { sendJson(res, 400, { error: 'aucun projet.' }); done(400); return; }
        const draft = rulesMod.generateDraft(pmapMod, qr.root);
        if (!draft.ok) { sendJson(res, 400, { error: draft.error }); done(400); return; }
        const cur = rulesMod.readProjectRules(qr.root);
        const diff = rulesMod.diffText(cur.exists ? cur.text : '', draft.text);
        sendJson(res, 200, { ok: true, text: draft.text, exists: !!cur.exists, diff, type: draft.type }); done(200); return;
      }
      if (req.method === 'GET' && p === '/extensions/export') {
        const qr = qRootOf();
        if (!qr.ok) { sendJson(res, 400, { error: qr.error }); done(400); return; }
        const bundle = {
          version: 1, exportedAt: new Date().toISOString(),
          mcp: mcpMod.toMcpServersJson(home),
          mcpTools: mcpMod.readToolsState(home),
          commands: commandsMod.listCommands(home, qr.root).map((c) => Object.assign({}, c)),
          agents: agentsMod.listAgents(home).filter((a) => !a.builtin),
          rules: { global: agentsMod.readGlobalRules(home),
            project: qr.root ? (rulesMod.readProjectRules(qr.root).text || '') : '' },
        };
        sendJson(res, 200, bundle); done(200); return;
      }
      if (req.method === 'POST' && p === '/extensions/import') {
        const body = await readBody(req);
        const qr = qRootOf();
        if (!qr.ok) { sendJson(res, 400, { error: qr.error }); done(400); return; }
        const report = { mcp: null, commands: [], agents: [], rules: [] };
        if (body.mcp) report.mcp = mcpMod.importMcpServersJson(home, body.mcp);
        if (Array.isArray(body.commands)) {
          for (const c of body.commands) {
            if (!c || !c.name) continue;
            const rc = commandsMod.saveCommand(home, qr.root, c.scope === 'project' ? 'project' : 'global',
              String(c.name), c.description, String(c.template || c.descriptionText || ''), c.args);
            report.commands.push({ name: String(c.name), ok: !!rc.ok, error: rc.error });
          }
        }
        if (Array.isArray(body.agents)) {
          for (const a of body.agents) {
            const ra = agentsMod.saveAgent(home, a);
            report.agents.push({ name: String((a && a.name) || ''), ok: !!ra.ok, error: ra.error });
          }
        }
        if (body.rules && typeof body.rules === 'object') {
          if (typeof body.rules.global === 'string') report.rules.push({ scope: 'global', ok: agentsMod.saveGlobalRules(home, body.rules.global).ok });
          if (qr.root && typeof body.rules.project === 'string' && body.rules.project) {
            const rp = rulesMod.saveProjectRules(qr.root, body.rules.project, { confirm: true });
            report.rules.push({ scope: 'project', ok: !!rp.ok, error: rp.error });
          }
        }
        if (log) { try { log.info('extensions import', { commands: report.commands.length, agents: report.agents.length }, corr); } catch (_) {} }
        sendJson(res, 200, { ok: true, report }); done(200); return;
      }
      sendJson(res, 404, { error: 'route inconnue.' }); done(404);
    };

    route().catch((e) => {
      const code = (e && e.code) || 500;
      try { sendJson(res, code, { error: code === 413 ? 'corps trop volumineux.' : code === 400 ? 'corps JSON invalide.' : 'erreur interne.' }); } catch (_) {}
      done(code);
    });
  }

  const server = http.createServer(handler);
  return { server, runs, handler };
}

function parseEnv(env) {
  env = env || process.env;
  const token = env.SUDO_AGENT_TOKEN ? String(env.SUDO_AGENT_TOKEN) : '';
  if (!token || token.length < 16) return { ok: false, error: 'SUDO_AGENT_TOKEN manquant (16+ caracteres requis).' };
  let port = 0;
  if (env.SUDO_AGENT_PORT !== undefined && env.SUDO_AGENT_PORT !== '') {
    port = parseInt(String(env.SUDO_AGENT_PORT), 10);
    if (!Number.isFinite(port) || port < 0 || port > 65535) return { ok: false, error: 'SUDO_AGENT_PORT invalide.' };
  }
  let provider = null;
  let providerIssue = null;
  const rawProvider = env.SUDO_AGENT_PROVIDER ? String(env.SUDO_AGENT_PROVIDER) : '';
  if (rawProvider) {
    let parsed = null;
    try { parsed = JSON.parse(rawProvider); } catch (_) { parsed = null; }
    if (!parsed) { providerIssue = 'SUDO_AGENT_PROVIDER n\'est pas du JSON valide.'; }
    else {
      const n = normalizeConfig(parsed);
      if (n.ok) provider = n.config;
      else providerIssue = n.error;
    }
  } else {
    providerIssue = 'provider non configure (SUDO_AGENT_PROVIDER absent).';
  }
  return { ok: true, token, port, provider, providerIssue };
}

function startFromEnv() {
  const parsed = parseEnv(process.env);
  if (!parsed.ok) {
    try { process.stderr.write('[sudo-agent] ' + parsed.error + '\n'); } catch (_) {}
    process.exitCode = 2;
    return null;
  }
  const log = createLogger({ component: 'agent' });
  let store = null;
  try { store = createStore({}); }
  catch (e) {
    try { process.stderr.write('[sudo-agent] store init failed: ' + String((e && e.message) || e) + '\n'); } catch (_) {}
    process.exitCode = 2;
    return null;
  }
  const registry = createRegistry();
  const ver = version();
  const app = createApp({ authToken: parsed.token, provider: parsed.provider, providerIssue: parsed.providerIssue, store, registry, log, version: ver });

  const shutdown = (sig) => {
    try { log.info('shutdown', { signal: sig }); } catch (_) {}
    try { mcpMod.disconnectAll((m) => { try { log.info('mcp', { msg: m }); } catch (_) {} }); } catch (_) {}
    try { execMod.stopAll(); } catch (_) {}
    try { app.server.close(() => process.exit(0)); } catch (_) { process.exit(0); }
    setTimeout(() => process.exit(0), 3000).unref();
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));

  app.server.on('error', (e) => {
    try { process.stderr.write('[sudo-agent] listen failed: ' + maskSecrets(String((e && e.message) || e)) + '\n'); } catch (_) {}
    try { log.error('listen failed', { error: maskSecrets(String((e && e.message) || e)).slice(0, 200) }); } catch (_) {}
    process.exit(2);
  });

  app.server.listen(parsed.port, HOST, () => {

    try {

      // R23-7 : duree des phases de demarrage, journalisee a part

      // (logs/startup.jsonl). On n ecrit PAS dans le journal v1 ici :

      // sa premiere ligne doit rester la banniere de session (P21).

      const chronoMod = require('./startup');

      const ch = new chronoMod.Chrono({ nom: 'agent', home: process.env.SUDO_STUDIO_HOME });

      ch.fin({ nom: 'agent', t: Number(process.env.SUDO_AGENT_T0) || (Date.now() - process.uptime() * 1000) }, 'pret sur le port ' + (parsed ? parsed.port : '?'));

    } catch (_) { /* un journal ne retarde jamais un demarrage */ }
    const addr = app.server.address();
    const port = addr && addr.port ? addr.port : parsed.port;
    try {
      // P72-0 : la racine d installation permet de lire build-manifest.json
      // (SHA agent/backend/runtime) et donc de savoir QUEL code tourne.
      const instRoot = process.env.SUDO_STUDIO_ROOT || path.resolve(__dirname, '..', '..');
      const ctx = contexteMateriel(parsed.provider);
      log.sessionHeader(gatherSessionInfo({ build: 'sudo-agent/' + ver, provider: publicProvider(parsed.provider),
        port: port, root: instRoot, hardware: ctx.hardwareLine, profil: ctx.profilLine,
        recommandation: ctx.recommandationLine }));
    } catch (_) {}
    // P63-B/P5/P6 : UN SEUL emplacement d'etat. L'ancien dossier global
    // (~/.sudo_studio/agent) n'est plus lu ni ecrit : il est DETECTE ici et
    // migre seulement si l'utilisateur a donne son accord explicite
    // (SUDO_AGENT_MIGRATE_HOME=approve au demarrage).
    try {
      const sd = require('./stateDir');
      const det = sd.detectLegacyHome({});
      if (det.present) {
        const approved = String(process.env.SUDO_AGENT_MIGRATE_HOME || '') === 'approve';
        const mig = sd.migrateHome(approved, {});
        try {
          log.warn('etat agent : ancien dossier detecte', {
            from: det.dir, to: det.target, elements: det.entries.length,
            migre: !!(mig && mig.ok && !mig.skipped), approuve: approved,
          });
          if (!approved) {
            log.warn('etat agent : migration possible sur accord', {
              commande: 'SUDO_AGENT_MIGRATE_HOME=approve puis redemarrer l agent',
            });
          }
        } catch (_) {}
      } else {
        try { log.info('etat agent', { home: sd.agentHome({}) }); } catch (_) {}
      }
    } catch (_) {}

    try { log.info('tools ready', { count: toolMod.toolNames().length, p8: toolMod.p8Available() }); } catch (_) {}
    try { log.info('listen', { host: HOST, port, sessions: store.count(), provider: !!parsed.provider }); } catch (_) {}
    // Handshake for the supervising extension (stdout, single JSON line).
    try { process.stdout.write(JSON.stringify({ ready: true, host: HOST, port, pid: process.pid, version: ver }) + '\n'); } catch (_) {}
  });
  return app;
}

if (require.main === module) startFromEnv();

module.exports = { createApp, parseEnv, startFromEnv, publicProvider, HOST };
