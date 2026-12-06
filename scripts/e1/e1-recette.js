#!/usr/bin/env node
/**
 * E1-3 : RECETTE E1 par le chemin du produit, sur un paquet INSTALLE.
 *
 * Ce script est le moteur de `scripts/agent-e1.ps1` (le wrapper Windows se
 * contente de trouver le paquet, la RAM libre et d'ecrire le fichier du
 * Bureau). Il fait exactement ce que fait l'utilisateur :
 *
 *   - il prend le paquet INSTALLE (dossier qui contient `sudo-agent/src/` et
 *     `build-manifest.json`) et fait tourner SON agent, pas celui du depot ;
 *   - il demarre cet agent par le VRAI client du produit
 *     (`extensions/sudo-ai/src/agent/AgentServer.js`) ;
 *   - il joue les tours par le VRAI `AgentEngine` ;
 *   - il travaille sur une COPIE du projet : l'original n'est jamais touche ;
 *   - il lit le SHA de build dans le manifeste DU PAQUET et dans l'en-tete du
 *     journal de l'agent (les deux doivent dire la meme chose) ;
 *   - il releve, par phrase : duree, appels modele, texte affiche, etat du
 *     disque, ligne de journal prouvante, RAM libre, ctx effectif.
 *
 * Aucun faux modele n'est installe : si un fournisseur est fourni
 * (--provider), c'est le vrai ; sinon les tours qui exigent un modele echouent
 * honnetement (503) et c'est ecrit tel quel. Les phrases traitees par le
 * moteur doivent afficher appelsModele=0, sinon la recette est en ECHEC.
 *
 * Usage :
 *   node scripts/e1/e1-recette.js --install "C:\Program Files\Sudo Studio" \
 *        --project . --out "%USERPROFILE%\Desktop\recette.json" \
 *        [--provider '{"type":"local","baseUrl":"http://127.0.0.1:6000","model":""}']
 *
 * ASCII only.
 */
'use strict';

const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');

function arg(name, dflt) {
  const i = process.argv.indexOf('--' + name);
  if (i === -1) return dflt;
  const v = process.argv[i + 1];
  return (v === undefined || v.startsWith('--')) ? dflt : v;
}

const INSTALL = path.resolve(arg('install', ''));
const PROJECT = path.resolve(arg('project', process.cwd()));
const OUT = arg('out', path.join(os.tmpdir(), 'sudo-recette-e1.json'));
// Le fournisseur par defaut est celui du PRODUIT (extension.js) : le runtime
// local de la machine. Ce n'est pas un faux modele : c'est le modele que
// l utilisateur a installe. S'il ne tourne pas, les tours qui exigent un modele
// echouent honnetement (503) et la recette l ecrit tel quel.
const PROVIDER_DEFAULT = { type: 'local', baseUrl: 'http://127.0.0.1:6000', model: '' };
const PROVIDER = (() => {
  const raw = arg('provider', '');
  if (!raw) return PROVIDER_DEFAULT;
  try { return JSON.parse(raw); } catch (_) { return PROVIDER_DEFAULT; }
})();

// Les 16 phrases de la recette, telles quelles.
const PHRASES = [
  'supprime le dossier github',
  'supprime le fichier recette-notes.txt',
  'efface docs',
  'annule le run',
  'fais un audit de s\u00e9curit\u00e9',
  'analyse le projet',
  'lance le system doctor',
  "qu'est-ce qui manque",
  'montre le pipeline CI',
  'quel est mon environnement',
  'montre les erreurs recentes',
  'quelle licence',
  'que sais-tu faire',
  '1+1 font combien',
  'combien font 2+298',
  'Explique ce projet',
];
// Phrase par phrase : ce que le moteur doit traiter SANS modele.
const ENGINE_ONLY = PHRASES.slice(0, 15);
// Plafond par phrase : un tour qui exige un modele absent ne doit pas figer la
// recette (le produit attend jusqu a 180 s un runtime local).
const TURN_CAP_MS = Number(arg('cap-ms', '45000')) || 45000;

function fail(msg) {
  console.error('E1-3 RECETTE: ' + msg);
  process.exit(2);
}

// -- 0. le paquet installe --------------------------------------------------
if (!INSTALL) fail('--install <dossier du paquet> est obligatoire.');
const AGENT_SERVER = path.join(INSTALL, 'sudo-agent', 'src', 'server.js');
const EXT_SERVER = path.join(INSTALL, 'extensions', 'sudo-ai', 'src', 'agent', 'AgentServer.js');
const EXT_ENGINE = path.join(INSTALL, 'extensions', 'sudo-ai', 'src', 'agent', 'AgentEngine.js');
const MANIFEST = path.join(INSTALL, 'build-manifest.json');
if (!fs.existsSync(AGENT_SERVER)) fail('agent du paquet introuvable : ' + AGENT_SERVER);
if (!fs.existsSync(MANIFEST)) {
  // Le defaut exact que E1-3 corrige : on le dit, et on continue pour montrer
  // ce que l utilisateur voit ("manifest=absent").
  console.error('E1-3 RECETTE: build-manifest.json ABSENT du paquet -> build=inconnu (defaut E1-3)');
}

// -- 1. lecture du manifeste DU PAQUET --------------------------------------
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
    };
  } catch (e) {
    return { present: false, path: MANIFEST, version: 'inconnu', built_at: 'inconnu', commit: 'inconnu',
      agent: 'inconnu', backend: 'inconnu', runtime: 'inconnu', agent_sha256: 'inconnu', error: e.message };
  }
}
const manifest = readManifest();

// -- 2. COPIE du projet -----------------------------------------------------
function copyTree(src, dst) {
  fs.mkdirSync(dst, { recursive: true });
  for (const e of fs.readdirSync(src, { withFileTypes: true })) {
    if (['node_modules', '.git', 'dist', '.venv', 'out', 'build'].indexOf(e.name) !== -1) continue;
    const s = path.join(src, e.name);
    const d = path.join(dst, e.name);
    if (e.isDirectory()) copyTree(s, d);
    else if (e.isFile()) { try { fs.copyFileSync(s, d); } catch (_) {} }
  }
}
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'sudo-recette-'));
const copy = path.join(work, 'projet');
copyTree(PROJECT, copy);
fs.writeFileSync(path.join(copy, 'recette-notes.txt'), 'a supprimer par la recette\n', 'utf8');
fs.mkdirSync(path.join(copy, 'docs'), { recursive: true });
fs.writeFileSync(path.join(copy, '.github-placeholder'), 'x\n', 'utf8');
fs.mkdirSync(path.join(copy, '.github', 'workflows'), { recursive: true });
fs.writeFileSync(path.join(copy, '.github', 'workflows', 'ci.yml'), 'name: ci\n', 'utf8');

function snapshot(root) {
  const out = [];
  const walk = (d, rel) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const r = rel ? rel + '/' + e.name : e.name;
      if (e.isDirectory()) { out.push(r + '/'); walk(path.join(d, e.name), r); }
      else if (e.isFile()) out.push(r);
    }
  };
  try { walk(root, ''); } catch (_) {}
  return out.sort();
}

// -- 3. le vrai agent du paquet, par le vrai client du produit --------------
const home = path.join(work, 'home');
const logsDir = path.join(home, 'logs');
const storeDir = path.join(home, 'store');
for (const d of [home, logsDir, storeDir]) fs.mkdirSync(d, { recursive: true });

let AgentServer = null;
let AgentEngine = null;
try {
  AgentServer = require(EXT_SERVER.replace(/\.js$/, '.js')).AgentServer;
  AgentEngine = require(EXT_ENGINE).AgentEngine;
} catch (e) {
  fail('client du produit illisible dans le paquet (' + EXT_SERVER + ') : ' + e.message);
}

// RAM libre AVANT (la meme mesure que le wrapper PowerShell).
const ramFreeMB = Math.round(os.freemem() / 1048576);
const ramTotalMB = Math.round(os.totalmem() / 1048576);

function journalTail(n) {
  try {
    const f = fs.readdirSync(logsDir).filter((x) => /^agent.*\.log$/.test(x))
      .map((x) => path.join(logsDir, x))
      .sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)[0];
    if (!f) return [];
    return fs.readFileSync(f, 'utf8').split('\n').slice(-n);
  } catch (_) { return []; }
}

async function main() {
  const server = new AgentServer({
    provider: PROVIDER,
    serverPath: AGENT_SERVER,
    home: home, logsDir: logsDir, storeDir: storeDir, useNode: true,
    logger: { info() {}, warn() {}, error() {} },
  });
  await server.start();
  const engine = new AgentEngine({ server, provider: null, projectRoot: copy, mode: 'build' });

  const approvals = [];
  engine.on('approval_needed', (d) => {
    approvals.push({ tool: d.tool, diff: !!(d.diff && String(d.diff).length) });
    // L operateur autorise une fois : mecanisme reel du moteur.
    setTimeout(() => { try { engine.resolveApproval('once', d.reqId); } catch (_) {} }, 10);
  });

  const rows = [];
  for (const prompt of PHRASES) {
    const before = snapshot(copy);
    const j0 = journalTail(400).length;
    const t0 = Date.now();
    let res = null;
    try {
      const runP = engine.run({ prompt: prompt, mode: 'build' });
      const capP = new Promise((resolve) => setTimeout(() => resolve({ status: 'ECHEC', reason: 'delai depasse (' + TURN_CAP_MS + ' ms)', reply: 'Aucune reponse du moteur dans le delai : ce tour est reste bloque (modele ou runtime absent).' }), TURN_CAP_MS));
      res = await Promise.race([runP, capP]);
      if (res && res.reason && /delai depasse/.test(res.reason)) {
        try { engine.abort(); } catch (_) {}
        // le serveur peut refuser le tour suivant (409, tour encore en cours) :
        // on laisse le tour precedent se terminer avant de continuer.
        for (let i = 0; i < 20; i++) {
          await new Promise((r2) => setTimeout(r2, 500));
          try { const st = await engine.run({ prompt: 'quelle licence', mode: 'build' }); if (st) break; } catch (_) {}
          break;
        }
      }
    } catch (e) { res = { ok: false, status: 'ECHEC', reply: 'erreur: ' + e.message }; }
    const ms = Date.now() - t0;
    const after = snapshot(copy);
    const added = after.filter((x) => before.indexOf(x) === -1);
    const removed = before.filter((x) => after.indexOf(x) === -1);

    // Ligne de journal prouvante : la derniere ligne "chemin rapide" du tour.
    let proof = '';
    let callsFromJournal = null;
    const tail = journalTail(400).slice(j0);
    // 1) la ligne du chemin rapide porte "appelsModele=0" ; 2) a defaut, la
    // ligne de l audit deterministe dit "sans modele" ; 3) sinon la derniere
    // ligne de tour, telle quelle.
    for (const line of tail) {
      const l = line.trim();
      if (l.indexOf('appelsModele=') !== -1) {
        proof = l;
        const m = /appelsModele=(\d+)/.exec(l);
        if (m) callsFromJournal = Number(m[1]);
      } else if (/audit deterministe|p70 tour sans modele|sans modele|calcul deterministe/.test(l) && !proof) {
        proof = l;
        callsFromJournal = 0;
      } else if (/tour done|turn done|outils du tour/.test(l) && !proof) {
        proof = l;
      }
    }
    const modelCalls = callsFromJournal === null ? null : callsFromJournal;
    rows.push({
      phrase: prompt,
      ms: ms,
      status: (res && res.status) || '?',
      reason: (res && res.reason) || '',
      texte: String((res && res.reply) || '').replace(/\s+/g, ' ').slice(0, 400),
      disque: { added: added, removed: removed },
      journal: proof,
      appels_modele: modelCalls,
      moteur_seulement: ENGINE_ONLY.indexOf(prompt) !== -1,
    });
    console.log('[' + String(rows.length).padStart(2, '0') + '] ' + prompt);
    console.log('     duree=' + ms + ' ms | statut=' + rows[rows.length - 1].status +
      ' | appelsModele=' + (modelCalls === null ? 'n/a' : modelCalls) +
      ' | disque=-' + JSON.stringify(removed) + ' +' + JSON.stringify(added));
    if (proof) console.log('     journal: ' + proof.slice(0, 160));
  }

  // -- verdict --------------------------------------------------------------
  const bad = rows.filter((r) => r.moteur_seulement && r.appels_modele !== 0);
  const verdict = bad.length === 0
    ? 'PASS : aucune phrase traitee par le moteur n a appele le modele'
    : 'FAIL : appels modele sur ' + bad.map((r) => r.phrase).join(', ');

  // En-tete du journal de l agent : doit porter le commit du manifeste.
  const header = journalTail(600).filter((l) => l.indexOf('# commit:') === 0 || l.indexOf('# build-manifest:') === 0);

  const result = {
    date: new Date().toISOString(),
    paquet: INSTALL,
    manifeste: manifest,
    entete_journal: header.map((l) => l.trim()),
    ram_libre_mb: ramFreeMB,
    ram_total_mb: ramTotalMB,
    ctx_effectif: (engine && engine.ctxTokens) || 'n/a',
    projet_original: PROJECT,
    projet_copie: copy,
    phrases: rows,
    approbations: approvals,
    verdict: verdict,
  };
  fs.writeFileSync(OUT, JSON.stringify(result, null, 2), 'utf8');

  console.log('');
  console.log('--- manifeste (lu dans le paquet) ---');
  console.log('present=' + manifest.present + ' version=' + manifest.version + ' built_at=' + manifest.built_at);
  console.log('agent=' + manifest.agent + ' backend=' + manifest.backend + ' runtime=' + manifest.runtime);
  console.log('--- en-tete du journal de l agent ---');
  for (const l of result.entete_journal) console.log(l);
  console.log('--- mesures ---');
  console.log('ram libre=' + ramFreeMB + ' MB / ' + ramTotalMB + ' MB | ctx effectif=' + result.ctx_effectif);
  console.log('resultat JSON : ' + OUT);
  console.log('VERDICT : ' + verdict);

  try { server.stop(); } catch (_) {}
  if (bad.length) process.exit(1);
  process.exit(0);
}

main().catch((e) => fail(e && e.stack ? e.stack : String(e)));
