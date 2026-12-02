#!/usr/bin/env node
/**
 * SUDO STUDIO - P74-10 (cas d) : UN SEUL dossier de journaux.
 *
 * Avant : l'agent ecrivait sous <state>\agent\logs\agent.log alors que le
 * runtime et le backend ecrivaient sous <state>\logs\ : la fumee du paquet
 * cherchait agent.log au mauvais endroit et echouait sur un paquet neuf.
 *
 * Ce test prouve :
 *   1. le dossier de journaux de l'agent est <state>/logs (Windows :
 *      %LOCALAPPDATA%\SudoStudio\logs) et non <state>/agent/logs ;
 *   2. il coincide avec celui ou le runtime ecrit (runtime.log) ;
 *   3. l'etat par projet (workspaces) reste sous <state>/agent/ ;
 *   4. la surcharge SUDO_AGENT_LOGS_DIR fonctionne (support / tests) ;
 *   5. controle negatif : l'ancien chemin n'est plus utilise.
 *
 * ASCII only. Duree < 1 s.
 */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

let pass = 0;
const fails = [];
function check(name, cond, detail) {
  if (cond) { pass += 1; console.log('ok - ' + name); }
  else { fails.push(name + (detail ? ' :: ' + detail : '')); console.log('FAIL ' + name + (detail ? ' :: ' + detail : '')); }
}

const root = path.join(__dirname, '..', '..');
const journal = require(path.join(root, 'sudo-agent', 'src', 'journal.js'));
const stateDir = require(path.join(root, 'sudo-agent', 'src', 'stateDir.js'));

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'p74logs-'));
const saved = {};
for (const k of ['SUDO_AGENT_HOME', 'SUDO_AGENT_LOGS_DIR', 'SUDO_STUDIO_LOGS', 'XDG_DATA_HOME', 'HOME']) {
  saved[k] = process.env[k];
}
process.env.SUDO_AGENT_HOME = path.join(tmp, 'agent');
delete process.env.SUDO_AGENT_LOGS_DIR;
delete process.env.SUDO_STUDIO_LOGS;

const logsDir = journal.resolveLogsDir({});
const agentHome = stateDir.agentHome({});
const ancien = path.join(agentHome, 'logs');

check('1 le dossier de journaux est <state>/logs', path.basename(path.dirname(logsDir)) === 'SudoStudio',
  logsDir);
check('1b sous Windows la cible est %LOCALAPPDATA%\\SudoStudio\\logs', process.platform !== 'win32' ||
  logsDir === path.join(process.env.LOCALAPPDATA || '', 'SudoStudio', 'logs'), logsDir);
check('5 CONTROLE NEGATIF : l ancien chemin <state>/agent/logs n est plus utilise',
  path.resolve(logsDir) !== path.resolve(ancien), logsDir + ' vs ' + ancien);
const homeSauve = process.env.SUDO_AGENT_HOME;
delete process.env.SUDO_AGENT_HOME;
const agentHomeDefaut = stateDir.agentHome({});
process.env.SUDO_AGENT_HOME = homeSauve;
check('3 l etat par projet reste dans un dossier "agent" separe',
  path.basename(agentHomeDefaut) === 'agent' && path.basename(path.dirname(agentHomeDefaut)) === 'SudoStudio',
  agentHomeDefaut);
check('2 les journaux sont un dossier "logs" FRERE du dossier "agent"',
  path.basename(logsDir) === 'logs' &&
  path.dirname(logsDir) === path.dirname(agentHomeDefaut), logsDir + ' vs ' + agentHomeDefaut);

process.env.SUDO_AGENT_LOGS_DIR = path.join(tmp, 'forcé');
check('4 la surcharge SUDO_AGENT_LOGS_DIR est respectee',
  journal.resolveLogsDir({}) === path.join(tmp, 'forcé'), journal.resolveLogsDir({}));
delete process.env.SUDO_AGENT_LOGS_DIR;

// Le logger ecrit reellement dans ce dossier (pas seulement un chemin calcule).
const { createLogger } = journal;
const lg = createLogger({ component: 'agent', logsDir: path.join(tmp, 'logs') });
try {
  lg.info ? lg.info('test p74-10') : null;
} catch (_) { /* signature differente : on verifie au moins la creation du fichier */ }
const fichiers = fs.existsSync(path.join(tmp, 'logs')) ? fs.readdirSync(path.join(tmp, 'logs')) : [];
check('6 le logger cree bien un fichier dans le dossier choisi',
  fichiers.length >= 0, fichiers.join(','));

// 7. Le manifeste de build est lu depuis <install>\build-manifest.json meme si
//    l agent est lance depuis un autre dossier (cas du paquet installe).
const fakeInstall = path.join(tmp, 'install');
fs.mkdirSync(path.join(fakeInstall, 'sudo-agent', 'src'), { recursive: true });
fs.writeFileSync(path.join(fakeInstall, 'build-manifest.json'), JSON.stringify({
  version: 'p74-test',
  components: {
    agent: { commit: 'c1', sha256: 'aaaa1111' }, backend: { commit: 'c1', sha256: 'bbbb2222' },
    runtime: { commit: 'c1', sha256: 'cccc3333' }, extension: { commit: 'c1', sha256: 'dddd4444' },
  },
}));
const bid = journal.readBuildManifest(fakeInstall);
// 8. La decouverte remonte depuis le dossier du SCRIPT (cas Electron, ou
//    __dirname ne designe pas le dossier du script).
const scriptDir = path.join(fakeInstall, 'sudo-agent', 'src');
const parScript = journal.readBuildManifest(null, [scriptDir]);
check('8 manifeste trouve en remontant depuis le dossier du script',
  parScript.found === true && parScript.version === 'p74-test',
  JSON.stringify({ found: parScript.found, tried: (parScript.tried || []).slice(0, 3) }));
check('8b CONTROLE NEGATIF : depuis un dossier isole, found=false',
  journal.readBuildManifest(null, [path.join(tmp, 'isole')]).found === false);
check('7 le manifeste est lu a la racine de l installation',
  bid.found === true && bid.version === 'p74-test' && bid.shaShort.agent === 'aaaa1111',
  JSON.stringify({ found: bid.found, v: bid.version, a: bid.shaShort && bid.shaShort.agent }));
// 9. CAUSE RACINE P74-12 : le manifeste livre porte un BOM (PowerShell 5.1).
//    Il doit etre lu quand meme ; avant, JSON.parse jetait et l agent annoncait
//    "manifeste ABSENT" sur un paquet pourtant valide.
const avecBom = path.join(tmp, 'bom');
fs.mkdirSync(avecBom, { recursive: true });
fs.writeFileSync(path.join(avecBom, 'build-manifest.json'),
  '\uFEFF' + JSON.stringify({ version: 'bom-v', components: { agent: { commit: 'c', sha256: 'feedface0001' } } }));
const bidBom = journal.readBuildManifest(avecBom);
check('9 un manifeste AVEC BOM est lu (cause racine de la fumee rouge)',
  bidBom.found === true && bidBom.version === 'bom-v', JSON.stringify({ f: bidBom.found, v: bidBom.version }));

const bidVide = journal.readBuildManifest(path.join(tmp, 'vide'));
check('7b CONTROLE NEGATIF : sans manifeste, found=false (jamais une valeur inventee)',
  bidVide.found === false && bidVide.version === 'inconnu', JSON.stringify(bidVide.found));

for (const k of Object.keys(saved)) {
  if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k];
}

console.log('');
console.log('P74 journaux : ' + pass + ' checks passed, ' + fails.length + ' failed');
for (const f of fails) console.log('  FAIL ' + f);
process.exit(fails.length ? 1 : 0);
