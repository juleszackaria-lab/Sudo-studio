#!/usr/bin/env node
/**
 * E3-2 : VERIFICATION DU MCP DISTANT SUR LE PC (Internet + jeton requis).
 *
 * Ce script ne tourne PAS dans l'integration continue : il a besoin d'un vrai
 * serveur MCP http(s) joignable et d'un jeton. Il fait exactement ce que fait
 * le produit, dans l'ordre :
 *
 *   1. ecrit la configuration du serveur distant (le jeton N'EST PAS ecrit :
 *      on passe le NOM d'une variable d'environnement, et le jeton part dans
 *      l'en-tete Authorization au moment de l'appel seulement) ;
 *   2. verifie les conditions d'usage (mode etanche, Internet) ;
 *   3. branche le serveur, liste ses outils ;
 *   4. appelle un outil (arguments en JSON sur la ligne de commande) ;
 *   5. affiche le resultat, la duree, et les trois compteurs.
 *
 * Exemples :
 *
 *   # mode etanche actif -> doit refuser, sans ouvrir de connexion
 *   node scripts/agent-e3-2-distant.js --url https://mcp.exemple.com/rpc \
 *     --serveur demo --token-env MCP_DEMO_TOKEN --sealed
 *
 *   # mode normal, Internet present -> liste et appel
 *   set MCP_DEMO_TOKEN=xxxxxxxx
 *   node scripts/agent-e3-2-distant.js --url https://mcp.exemple.com/rpc \
 *     --serveur demo --tool echo --args "{\"texte\":\"bonjour\"}"
 *
 *   # hors ligne (coupez le Wi-Fi) -> doit refuser proprement
 *   # ou, sans couper le reseau, pour montrer le meme chemin :
 *   node scripts/agent-e3-2-distant.js --url https://... --simuler-hors-ligne --attendu refus-offline
 *
 * Code de sortie : 0 si le resultat est celui attendu, 1 sinon.
 * ASCII only.
 */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

const SRC = path.join(__dirname, '..', 'sudo-agent', 'src');
const mcp = require(path.join(SRC, 'mcp.js'));

function arg(nom, defaut) {
  const i = process.argv.indexOf('--' + nom);
  if (i === -1) return defaut;
  const v = process.argv[i + 1];
  if (v === undefined || v.startsWith('--')) return true;
  return v;
}

const url = arg('url', '');
const serveur = arg('serveur', 'distant-demo');
const tokenEnv = arg('token-env', 'MCP_DEMO_TOKEN');
const outil = arg('tool', '');
const argsJson = arg('args', '{}');
const sealed = arg('sealed', false) === true;
const simulHorsLigne = arg('simuler-hors-ligne', false) === true;
const attendu = arg('attendu', ''); // 'refus-sealed' | 'refus-offline' | 'ok'

if (!url) {
  console.log('usage : node scripts/agent-e3-2-distant.js --url <https://...> [--serveur nom]');
  console.log('        [--token-env VAR] [--tool nom] [--args \'{"k":"v"}\'] [--sealed] [--attendu refus-sealed|refus-offline|ok]');
  process.exit(2);
}

const HOME = path.join(os.tmpdir(), 'e32-distant-' + process.pid);
const cfg = { transport: 'http', url: url, timeoutMs: 15000 };
const token = process.env[tokenEnv] || '';
const t0 = Date.now();

function verdict(ok, texte) {
  console.log((ok ? 'OK    ' : 'ECHEC ') + texte + '  [' + (Date.now() - t0) + ' ms]');
  process.exit(ok ? 0 : 1);
}

(async function main() {
  console.log('serveur   : ' + serveur);
  console.log('url       : ' + url);
  console.log('jeton     : ' + (token ? 'present (' + tokenEnv + ', ' + token.length + ' caracteres)' : 'ABSENT (' + tokenEnv + ')'));
  console.log('mode      : ' + (sealed ? 'etanche impose' : 'normal'));
  const serveurs = {};
  serveurs[serveur] = cfg;
  mcp.saveConfig(HOME, serveurs);
  mcp.allowServer(HOME, serveur, '*');
  if (sealed) {
    // L'etat du mode etanche vit dans le dossier AGENT (stateDir).
    const { agentHome } = require(path.join(SRC, 'stateDir.js'));
    const dir = agentHome({ home: HOME });
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'sealed_mode.json'), JSON.stringify({ sealed_mode: true }));
  }
  if (simulHorsLigne) {
    // Simulation explicite : le PC est en ligne, on force "pas d'Internet"
    // pour montrer le refus. Sur un vrai PC hors ligne, ne pas passer l'option.
    mcp.setNetProbe(async () => false);
  }

  // 1. conditions d'usage
  const pre = await mcp.remotePreflight(HOME, serveur, cfg);
  console.log('preflight : ' + (pre.ok ? 'autorise' : 'refuse (' + pre.code + ') ' + pre.error));
  if (attendu === 'refus-sealed') {
    verdict(!pre.ok && pre.code === 'sealed', 'refus en mode etanche, message clair');
  }
  if (attendu === 'refus-offline') {
    verdict(!pre.ok && pre.code === 'offline', 'refus hors ligne, message clair');
  }
  if (!pre.ok) verdict(false, 'serveur distant indisponible : ' + pre.error);

  // 2. branchement et outils
  let outils = [];
  try {
    outils = await mcp.listTools(HOME, serveur, (m) => console.log('  mcp : ' + m));
  } catch (e) {
    verdict(false, 'branchement impossible : ' + String((e && (e.french || e.message)) || e));
  }
  console.log('outils    : ' + outils.length);
  for (const o of outils.slice(0, 20)) console.log('  - ' + o.name + ' : ' + String(o.description || '').slice(0, 100));

  // 3. appel
  if (!outil) verdict(outils.length > 0, 'branchement + tools/list reels');
  let args = {};
  try { args = JSON.parse(argsJson); }
  catch (_) { verdict(false, '--args doit etre un JSON valide'); }
  console.log('appel     : ' + serveur + '/' + outil + ' ' + JSON.stringify(args));
  try {
    const r = await mcp.callTool(HOME, serveur, outil, args, { timeoutMs: 20000 },
      (m) => console.log('  mcp : ' + m));
    console.log('resultat  : ' + String(r.text || '').slice(0, 1200));
    verdict(!!r.ok, 'appel distant reel (' + (r.ms || 0) + ' ms)');
  } catch (e) {
    verdict(false, 'appel impossible : ' + String((e && (e.french || e.message)) || e));
  }
})().catch((e) => verdict(false, 'crash : ' + String((e && e.message) || e)));
