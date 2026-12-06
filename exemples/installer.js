#!/usr/bin/env node
/**
 * E3-2 : installe les exemples (serveur MCP documents + skill revue-cahier)
 * dans un dossier agent Sudo Studio.
 *
 *   node exemples/installer.js --home <dossier agent> --root <projet> [--force]
 *
 * Ne touche a rien d'autre : mcp.json est fusionne, le skill est copie, puis
 * active. Aucun reseau, aucune dependance.
 */
'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');

const mcpMod = require('../sudo-agent/src/mcp');
const skillsMod = require('../sudo-agent/src/skills');

function arg(nom, defaut) {
  const i = process.argv.indexOf('--' + nom);
  return i !== -1 && process.argv[i + 1] ? process.argv[i + 1] : defaut;
}

const home = arg('home', process.env.SUDO_STUDIO_HOME || path.join(os.homedir(), 'SudoStudio'));
const root = arg('root', process.cwd());
const force = process.argv.indexOf('--force') !== -1;
const ici = __dirname;

function main() {
  const serveur = path.join(ici, 'mcp-documents', 'server.js');
  if (!fs.existsSync(serveur)) return { ok: false, error: 'serveur exemple introuvable : ' + serveur };

  const servers = mcpMod.loadConfig(home) || {};
  if (servers.documents && !force) {
    return { ok: false, error: 'le serveur MCP "documents" existe deja (--force pour le remplacer).' };
  }
  servers.documents = {
    transport: 'stdio',
    command: process.execPath || 'node',
    args: [serveur, '--root', path.resolve(root)],
    description: 'Recherche dans les documents du projet (exemple E3-2)',
  };
  const cfgErreur = mcpMod.validateServerConfig('documents', servers.documents);
  if (cfgErreur) return { ok: false, error: cfgErreur };
  mcpMod.saveConfig(home, servers);
  // Le serveur d'exemple est un exemple : l'installateur joue le role de
  // l'administrateur et l'ajoute a la liste d'autorisation (fail-closed sinon).
  mcpMod.allowServer(home, 'documents', '*');

  const source = path.join(ici, 'skills', 'revue-cahier');
  const dest = path.join(skillsMod.globalDir(home), 'revue-cahier');
  fs.mkdirSync(dest, { recursive: true });
  fs.copyFileSync(path.join(source, 'SKILL.md'), path.join(dest, 'SKILL.md'));
  const act = skillsMod.setActive(home, root, 'global', 'revue-cahier', true);
  if (!act.ok) return { ok: false, error: act.error };

  // mcp.json vit dans le dossier agent (stateDir), pas a la racine du home.
  return { ok: true, home, root, serveur, skill: dest,
    mcpJson: require('../sudo-agent/src/stateDir').agentHome({ home })
      + path.sep + 'mcp.json' };
}

const r = main();
if (!r.ok) {
  process.stderr.write('ECHEC : ' + r.error + '\n');
  process.exit(1);
}
process.stdout.write('OK exemple MCP "documents" + skill "revue-cahier" installes\n');
process.stdout.write('  serveur : ' + r.serveur + '\n');
process.stdout.write('  skill   : ' + r.skill + '\n');
process.stdout.write('  config  : ' + r.mcpJson + '\n');
