#!/usr/bin/env node
/**
 * SUDO STUDIO - E3-2 : serveur MCP d'EXEMPLE (transport stdio, hors ligne).
 *
 * Outil 1 : chercher_documents { requete (texte, obligatoire), limite (entier,
 *           defaut 5) } -> lignes du projet qui contiennent la requete.
 * Outil 2 : lister_documents { dossier? } -> liste des .md/.txt du projet.
 *
 * Protocole : JSON-RPC 2.0, une ligne JSON par message, sur stdin/stdout
 * (initialize, notifications/initialized, tools/list, tools/call). Le serveur
 * ecrit ses traces sur stderr : stdout reste reserve au protocole.
 *
 * Aucune dependance, aucun reseau. Racine cherchee : $MCP_DOCS_ROOT, sinon le
 * dossier courant, sinon le dossier du projet passe en argument (--root).
 *
 * ASCII only.
 */
'use strict';

const fs = require('fs');
const path = require('path');

const EXT = ['.md', '.txt', '.rst', '.adoc'];
const IGNORE = ['.git', 'node_modules', 'dist', 'build', 'out', '.venv', 'target', 'coverage'];

function racine() {
  const i = process.argv.indexOf('--root');
  if (i !== -1 && process.argv[i + 1]) return path.resolve(process.argv[i + 1]);
  if (process.env.MCP_DOCS_ROOT) return path.resolve(process.env.MCP_DOCS_ROOT);
  return process.cwd();
}

function plier(s) {
  return String(s || '').toLowerCase()
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '');
}

function fichiers(dir, acc, profondeur) {
  if (profondeur > 6) return acc;
  let entrees = [];
  try { entrees = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { return acc; }
  for (const e of entrees) {
    if (e.name.startsWith('.') && e.name !== '.') continue;
    if (IGNORE.indexOf(e.name) !== -1) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) fichiers(p, acc, profondeur + 1);
    else if (EXT.indexOf(path.extname(e.name).toLowerCase()) !== -1) acc.push(p);
    if (acc.length >= 400) break;
  }
  return acc;
}

function rel(p) { return path.relative(racine(), p).split(path.sep).join('/'); }

function chercherDocuments(args) {
  const requete = String((args && args.requete) || '').trim();
  const limite = Math.max(1, Math.min(50, Number((args && args.limite) || 5)));
  if (!requete) return 'Argument "requete" manquant : donne un mot ou une phrase a chercher.';
  const aiguille = plier(requete);
  const trouves = [];
  for (const f of fichiers(racine(), [], 0)) {
    let texte = '';
    try { texte = fs.readFileSync(f, 'utf8'); } catch (_) { continue; }
    const lignes = texte.split(/\r?\n/);
    for (let i = 0; i < lignes.length; i++) {
      if (plier(lignes[i]).indexOf(aiguille) === -1) continue;
      trouves.push(rel(f) + ':' + (i + 1) + ': ' + lignes[i].trim().slice(0, 200));
      if (trouves.length >= limite) break;
    }
    if (trouves.length >= limite) break;
  }
  if (!trouves.length) return 'Aucun document ne contient "' + requete + '" (racine : ' + racine() + ').';
  return trouves.length + ' resultat(s) pour "' + requete + '" :\n' + trouves.join('\n');
}

function listerDocuments(args) {
  const sous = (args && args.dossier) ? path.join(racine(), String(args.dossier)) : racine();
  const liste = fichiers(sous, [], 0).map(rel).sort().slice(0, 60);
  if (!liste.length) return 'Aucun document (' + EXT.join(', ') + ') sous ' + rel(sous || racine()) + '.';
  return liste.length + ' document(s) :\n' + liste.join('\n');
}

const OUTILS = [
  {
    name: 'chercher_documents',
    description: 'Cherche une phrase dans les documents du projet et rend fichier:ligne.',
    inputSchema: {
      type: 'object',
      properties: {
        requete: { type: 'string', description: 'Texte a chercher (accents ignores).' },
        limite: { type: 'integer', description: 'Nombre maximum de resultats.', default: 5 },
      },
      required: ['requete'],
    },
  },
  {
    name: 'lister_documents',
    description: 'Liste les documents texte du projet (markdown, txt).',
    inputSchema: {
      type: 'object',
      properties: {
        dossier: { type: 'string', description: 'Sous-dossier a explorer (facultatif).' },
      },
      required: [],
    },
  },
];

function reponse(id, result) { return { jsonrpc: '2.0', id, result }; }
function erreur(id, code, message) { return { jsonrpc: '2.0', id, error: { code, message } }; }

function traiter(msg) {
  const method = msg && msg.method;
  if (method === 'initialize') {
    return reponse(msg.id, {
      protocolVersion: (msg.params && msg.params.protocolVersion) || '2024-11-05',
      capabilities: { tools: {} },
      serverInfo: { name: 'exemple-documents', version: '1.0.0' },
    });
  }
  if (method === 'notifications/initialized' || method === 'initialized') return null;
  if (method === 'tools/list') return reponse(msg.id, { tools: OUTILS });
  if (method === 'tools/call') {
    const nom = msg.params && msg.params.name;
    const args = (msg.params && msg.params.arguments) || {};
    try {
      if (nom === 'chercher_documents') {
        const texte = chercherDocuments(args);
        const vide = /^Aucun document|^Argument "requete" manquant/.test(texte);
        return reponse(msg.id, { content: [{ type: 'text', text: texte }], isError: vide });
      }
      if (nom === 'lister_documents') {
        return reponse(msg.id, { content: [{ type: 'text', text: listerDocuments(args) }] });
      }
      return erreur(msg.id, -32601, 'outil inconnu : ' + String(nom));
    } catch (e) {
      return erreur(msg.id, -32000, 'erreur outil : ' + String((e && e.message) || e));
    }
  }
  if (msg && msg.id !== undefined && msg.id !== null) {
    return erreur(msg.id, -32601, 'methode inconnue : ' + String(method));
  }
  return null;
}

let tampon = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (bloc) => {
  tampon += bloc;
  let fin = tampon.indexOf('\n');
  while (fin !== -1) {
    const ligne = tampon.slice(0, fin).trim();
    tampon = tampon.slice(fin + 1);
    fin = tampon.indexOf('\n');
    if (!ligne) continue;
    let msg = null;
    try { msg = JSON.parse(ligne); }
    catch (_) {
      process.stdout.write(JSON.stringify(erreur(null, -32700, 'JSON invalide')) + '\n');
      continue;
    }
    const rep = traiter(msg);
    if (rep) process.stdout.write(JSON.stringify(rep) + '\n');
  }
});

process.stdin.on('end', () => process.exit(0));
process.stderr.write('[exemple-documents] pret, racine=' + racine() + '\n');
