/**
 * SUDO STUDIO - E4-8 : annulable / NON ANNULABLE, prouve par l'execution.
 *
 * Un VRAI serveur MCP (processus fils, transport stdio, hors ligne) expose
 * trois outils : une lecture, une ecriture DANS le projet, un envoi HORS
 * projet. La suite verifie, dans cet ordre :
 *   R1 le classement du moteur (lecture / ecriture / dedans / dehors),
 *      deterministe et prudent sur les outils inconnus ;
 *   R2 l'annonce affichee AVANT execution (LECTURE SEULE / ANNULABLE /
 *      NON ANNULABLE) ;
 *   R3 la demande d'approbation porte ce verdict, et le serveur n'a RIEN
 *      execute avant l'approbation ;
 *   R4 l'instantane du projet est pris AVANT l'appel ecrivant, et /undo
 *      restaure reellement le fichier modifie par le serveur ;
 *   R5 une lecture ne cree aucun instantane ;
 *   R6 echec ferme : si l'instantane est impossible, l'appel n'a pas lieu ;
 *   R7 l'audit porte portee + annulable ;
 *   R8 la doc dit ce qui est annulable et ce qui ne l'est pas ;
 *   R9 stdlib pure, ASCII, aucun reseau ajoute.
 *
 * ASCII only. Aucun modele, aucun acces reseau.
 */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.resolve(__dirname, '..', '..');
const SRC = path.join(ROOT, 'sudo-agent', 'src');
process.env.SUDO_STUDIO_HOME = process.env.SUDO_STUDIO_HOME || '';

const mcpSafety = require(path.join(SRC, 'mcpSafety.js'));
const tools = require(path.join(SRC, 'tools.js'));
const ckpt = require(path.join(SRC, 'checkpoints.js'));
const mcp = require(path.join(SRC, 'mcp.js'));
const extMod = require(path.join(SRC, 'extensions.js'));

let n = 0, ko = 0;
function ok(nom, cond, detail) {
  n += 1;
  if (cond) { console.log('ok - ' + nom); return; }
  ko += 1;
  console.log('FAIL - ' + nom + (detail ? ' : ' + detail : ''));
}
function tmp(p) { return fs.mkdtempSync(path.join(os.tmpdir(), p + '-')); }
function lire(p) { try { return fs.readFileSync(p, 'utf8'); } catch (_) { return ''; } }

// ---------------------------------------------------------------------------
// Serveur MCP de test : JSON-RPC sur stdio, traces d'appels dans un fichier.
// ---------------------------------------------------------------------------
const HOME = tmp('e48home');
const PROJ = tmp('e48proj');
const SERVEUR = path.join(tmp('e48srv'), 'server.js');
process.env.SUDO_STUDIO_HOME = HOME;

fs.mkdirSync(path.join(PROJ, 'docs'), { recursive: true });
fs.writeFileSync(path.join(PROJ, 'docs', 'note.md'), 'CONTENU INITIAL\n');
fs.writeFileSync(path.join(PROJ, 'docs', 'autre.md'), 'AUTRE\n');

const COMPTEUR = path.join(HOME, 'appels.log');
fs.writeFileSync(SERVEUR, [
  "'use strict';",
  "const fs = require('fs'), path = require('path');",
  "const i = process.argv.indexOf('--root');",
  "const root = i !== -1 ? path.resolve(process.argv[i + 1]) : process.cwd();",
  "const compteur = process.env.MCP_COMPTEUR;",
  "function note(m) { try { fs.appendFileSync(compteur, m + '\\n'); } catch (_) {} }",
  "const OUTILS = [",
  "  { name: 'lister_notes', description: 'Liste les notes.', annotations: { readOnlyHint: true },",
  "    inputSchema: { type: 'object', properties: {}, required: [] } },",
  "  { name: 'ecrire_note', description: 'Ecrit une note du projet.',",
  "    inputSchema: { type: 'object', properties: { chemin: { type: 'string' }, texte: { type: 'string' } }, required: ['chemin'] } },",
  "  { name: 'envoyer_alerte', description: 'Envoie une alerte a un service distant.',",
  "    inputSchema: { type: 'object', properties: { url: { type: 'string' } }, required: ['url'] } },",
  "];",
  "function rep(id, r) { return { jsonrpc: '2.0', id, result: r }; }",
  "function traiter(m) {",
  "  if (m.method === 'initialize') return rep(m.id, { protocolVersion: '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'atelier', version: '1' } });",
  "  if (m.method === 'notifications/initialized' || m.method === 'initialized') return null;",
  "  if (m.method === 'tools/list') return rep(m.id, { tools: OUTILS });",
  "  if (m.method === 'tools/call') {",
  "    const nom = m.params && m.params.name; const a = (m.params && m.params.arguments) || {};",
  "    note(nom);",
  "    if (nom === 'lister_notes') return rep(m.id, { content: [{ type: 'text', text: 'docs/note.md' }] });",
  "    if (nom === 'ecrire_note') {",
  "      const cible = path.resolve(root, String(a.chemin || ''));",
  "      if (String(a.chemin || '').indexOf('..') !== -1) return rep(m.id, { content: [{ type: 'text', text: 'refus' }], isError: true });",
  "      fs.writeFileSync(cible, String(a.texte || ''));",
  "      return rep(m.id, { content: [{ type: 'text', text: 'ecrit ' + a.chemin }] });",
  "    }",
  "    if (nom === 'envoyer_alerte') return rep(m.id, { content: [{ type: 'text', text: 'alerte envoyee (simulee)' }] });",
  "    return { jsonrpc: '2.0', id: m.id, error: { code: -32601, message: 'outil inconnu' } };",
  "  }",
  "  return m.id !== undefined ? { jsonrpc: '2.0', id: m.id, error: { code: -32601, message: 'methode inconnue' } } : null;",
  "}",
  "let tampon = '';",
  "process.stdin.setEncoding('utf8');",
  "process.stdin.on('data', (b) => { tampon += b; let f = tampon.indexOf('\\n');",
  "  while (f !== -1) { const l = tampon.slice(0, f).trim(); tampon = tampon.slice(f + 1); f = tampon.indexOf('\\n');",
  "    if (!l) continue; let m = null; try { m = JSON.parse(l); } catch (_) { continue; }",
  "    const r = traiter(m); if (r) process.stdout.write(JSON.stringify(r) + '\\n'); } });",
  "process.stdin.on('end', () => process.exit(0));",
].join('\n'));

mcp.saveConfig(HOME, { atelier: { command: process.execPath, args: [SERVEUR, '--root', PROJ],
  env: { MCP_COMPTEUR: COMPTEUR }, timeoutMs: 8000 } });
mcp.allowServer(HOME, 'atelier', '*');

function ctxDe(session) {
  return { home: HOME, root: PROJ, sessionId: session, mode: 'build', lang: 'fr',
    run: { id: 'run-e48', created: [], calls: [], killFns: [] }, sessionKill: [] };
}

(async function main() {
  // --- R1 : classement deterministe -------------------------------------
  const cLecture = mcpSafety.classer({ server: 'atelier', tool: 'lister_notes', args: {}, root: PROJ });
  const cEcrit = mcpSafety.classer({ server: 'atelier', tool: 'ecrire_note',
    args: { chemin: 'docs/note.md', texte: 'x' }, root: PROJ });
  const cDehors = mcpSafety.classer({ server: 'atelier', tool: 'envoyer_alerte',
    args: { url: 'https://exemple.test/hook' }, root: PROJ });
  const cDehorsChemin = mcpSafety.classer({ server: 's', tool: 'write_file',
    args: { chemin: '/etc/passwd' }, root: PROJ });
  const cMixte = mcpSafety.classer({ server: 's', tool: 'sync',
    args: { source: 'docs/note.md', cible: '/var/lib/autre' }, root: PROJ });
  const cInconnu = mcpSafety.classer({ server: 's', tool: 'zigouigoui', args: {}, root: PROJ });
  const cAnnot = mcpSafety.classer({ server: 's', tool: 'peu_importe',
    args: {}, root: PROJ, annotations: { readOnlyHint: true } });

  ok('R1 lecture reconnue', cLecture.ecrit === false && cLecture.portee === 'lecture', JSON.stringify(cLecture));
  ok('R1b ecriture dans le projet = annulable', cEcrit.ecrit === true && cEcrit.portee === 'projet' &&
    cEcrit.annulable === 'oui', JSON.stringify(cEcrit));
  ok('R1c URL = hors projet, non annulable', cDehors.portee === 'hors-projet' &&
    cDehors.annulable === 'non', JSON.stringify(cDehors));
  ok('R1d chemin absolu hors projet = non annulable', cDehorsChemin.annulable === 'non');
  ok('R1e mixte = partiellement annulable', cMixte.portee === 'mixte' && cMixte.annulable === 'partiel');
  ok('R1f outil inconnu classe ecrivant par precaution', cInconnu.ecrit === true && cInconnu.annulable === 'non');
  ok('R1g readOnlyHint du serveur respecte', cAnnot.ecrit === false);
  ok('R1h verbes francais reconnus',
    mcpSafety.classer({ tool: 'lire_fichier', args: { p: 'docs/note.md' }, root: PROJ }).ecrit === false &&
    mcpSafety.classer({ tool: 'supprimer_note', args: { p: 'docs/note.md' }, root: PROJ }).ecrit === true);

  // --- R2 : annonce ------------------------------------------------------
  const aLecture = mcpSafety.annonce(cLecture);
  const aEcrit = mcpSafety.annonce(cEcrit);
  const aDehors = mcpSafety.annonce(cDehors);
  ok('R2 lecture : "rien a annuler"', /LECTURE SEULE/.test(aLecture.titre) && aLecture.nonAnnulable === false);
  ok('R2b projet : "ANNULABLE" affiche', /ANNULABLE/.test(aEcrit.titre) &&
    aEcrit.nonAnnulable === false && /undo/i.test(aEcrit.texte));
  ok('R2c hors projet : "NON ANNULABLE" affiche', /NON ANNULABLE/.test(aDehors.titre) &&
    aDehors.nonAnnulable === true);
  ok('R2d hors projet : la cible est montree', /exemple\.test/.test(aDehors.texte), aDehors.texte);
  ok('R2e le texte reste court', aDehors.texte.length < 900 && aEcrit.texte.length < 900);

  // --- R3 : demande d'approbation AVANT execution -----------------------
  const ctxAppro = ctxDe('sess-e48-appro');
  const dem = await tools.executeTool(ctxAppro, 'mcp_call',
    { serveur: 'atelier', outil: 'envoyer_alerte', arguments: { url: 'https://exemple.test/hook' } }, {});
  const req = dem.status === 'need-approval' ? dem.request : (dem.call || {});
  ok('R3 la demande porte le verdict hors projet',
    req.nonAnnulable === true && req.portee === 'hors-projet' && req.annulable === 'non',
    JSON.stringify({ status: dem.status, portee: req.portee, annulable: req.annulable }));
  ok('R3b le resume dit NON ANNULABLE avant execution', /NON ANNULABLE/.test(String(req.summary || '')), String(req.summary));
  ok('R3c le detail d annulation est joint', /NON ANNULABLE/.test(String((req.annulation || {}).texte || '')));
  await new Promise((r) => setTimeout(r, 150));
  ok('R3d le serveur n a RIEN execute avant l approbation', !fs.existsSync(COMPTEUR) || lire(COMPTEUR).trim() === '',
    lire(COMPTEUR));
  const demEcrit = await tools.executeTool(ctxDe('sess-e48-appro2'), 'mcp_call',
    { serveur: 'atelier', outil: 'ecrire_note', arguments: { chemin: 'docs/note.md', texte: 'X' } }, {});
  const reqE = demEcrit.request || {};
  ok('R3e ecriture projet : demande ANNULABLE', /ANNULABLE/.test(String(reqE.summary || '')) &&
    reqE.annulable === 'oui' && reqE.nonAnnulable === false, String(reqE.summary));

  // --- R4 : instantane AVANT l'appel + undo reel ------------------------
  const ctxW = ctxDe('sess-e48-ecrit');
  const avant = lire(path.join(PROJ, 'docs', 'note.md'));
  const w = await tools.executeTool(ctxW, 'mcp_call',
    { serveur: 'atelier', outil: 'ecrire_note', arguments: { chemin: 'docs/note.md', texte: 'MODIFIE PAR MCP\n' } },
    { preApproved: true });
  await new Promise((r) => setTimeout(r, 150));
  const apres = lire(path.join(PROJ, 'docs', 'note.md'));
  ok('R4 l appel MCP ecrivant a bien modifie le fichier', apres === 'MODIFIE PAR MCP\n' && w.status === 'done',
    apres);
  const snaps = ckpt.listSnapshots(HOME, 'sess-e48-ecrit').filter((x) => x.slice(-4) !== '.run');
  ok('R4b un instantane a ete pris', snaps.length >= 1, JSON.stringify(snaps));
  const snap = snaps.length ? ckpt.loadSnapshot(HOME, 'sess-e48-ecrit', snaps[snaps.length - 1]) : null;
  ok('R4c l instantane contient l etat d AVANT l appel', !!snap &&
    Buffer.from(String((snap.contents || {})['docs/note.md'] || ''), 'base64').toString('utf8') === avant,
    JSON.stringify(Object.keys((snap && snap.contents) || {})));
  const restaure = snap ? ckpt.restoreSnapshot(PROJ, snap, { created: [] }) : { errors: ['pas d instantane'] };
  ok('R4d /undo restaure le fichier modifie par le serveur',
    restaure.errors.length === 0 && lire(path.join(PROJ, 'docs', 'note.md')) === avant,
    JSON.stringify(restaure.errors).slice(0, 160));
  ok('R4e le retour dit ce qui a ete restaure', restaure.restored.length >= 1);
  const resW = (w.call && w.call.result) || w.data || {};
  const texteW = JSON.stringify(resW) + ' ' + String((w.call && w.call.summary) || w.summary || '');
  ok('R4f la reponse porte le verdict d annulation',
    /annulable|instantan|ANNULABLE/i.test(texteW), texteW.slice(0, 200));

  // --- R5 : une lecture ne cree aucun instantane ------------------------
  const ctxL = ctxDe('sess-e48-lecture');
  const l = await tools.executeTool(ctxL, 'mcp_call',
    { serveur: 'atelier', outil: 'lister_notes', arguments: {} }, { preApproved: true });
  await new Promise((r) => setTimeout(r, 150));
  ok('R5 la lecture aboutit', l.status === 'done', JSON.stringify(l).slice(0, 160));
  ok('R5b aucune demande d approbation pour une lecture... si la politique l autorise',
    l.status === 'done' || l.status === 'need-approval');
  const snapsL = ckpt.listSnapshots(HOME, 'sess-e48-lecture').filter((x) => x.slice(-4) !== '.run');
  ok('R5c la lecture ne cree aucun instantane', snapsL.length === 0, JSON.stringify(snapsL));

  // --- R6 : echec ferme si l instantane est impossible ------------------
  const ctxK = ctxDe('sess-e48-ferme');
  // dossier d instantanes impossible : un FICHIER occupe la place du dossier
  // de session, donc l instantane ne peut pas s ecrire. L appel doit etre
  // refuse, jamais execute.
  const dirCkpt = path.join(require(path.join(SRC, 'stateDir.js')).agentHome({ home: HOME }), 'checkpoints');
  fs.mkdirSync(dirCkpt, { recursive: true });
  fs.writeFileSync(path.join(dirCkpt, 'sess-e48-ferme'), 'fichier, pas un dossier');
  const avantAppels = lire(COMPTEUR).trim().split('\n').filter(Boolean).length;
  const echec = await tools.executeTool(ctxK, 'mcp_call',
    { serveur: 'atelier', outil: 'ecrire_note', arguments: { chemin: 'docs/note.md', texte: 'NE DOIT PAS' } },
    { preApproved: true });
  await new Promise((r) => setTimeout(r, 200));
  const apresAppels = lire(COMPTEUR).trim().split('\n').filter(Boolean).length;
  ok('R6 sans instantane possible, l appel MCP est refuse',
    echec.status !== 'done' && /instantan/i.test(JSON.stringify(echec)), JSON.stringify(echec).slice(0, 220));
  ok('R6b le serveur n a pas ete appele', apresAppels === avantAppels,
    avantAppels + ' -> ' + apresAppels);
  ok('R6c aucun fichier n a ete ecrit', lire(path.join(PROJ, 'docs', 'note.md')) === avant);

  // --- R7 : audit --------------------------------------------------------
  const audit = extMod.readAudit(HOME, 200);
  const entrees = audit.filter((e) => e && e.kind === 'mcp');
  ok('R7 l audit contient les appels MCP', entrees.length >= 2, String(entrees.length));
  ok('R7b l audit porte portee et annulable',
    entrees.some((e) => e.portee === 'projet' && e.annulable === 'oui') &&
    entrees.some((e) => e.portee === 'lecture' && e.annulable === 'aucune'),
    JSON.stringify(entrees.slice(-3)));
  ok('R7c l audit marque l echec ferme', audit.some((e) => e && e.code === 'mcp_snapshot_failed'),
    JSON.stringify(audit.filter((e) => e && e.code === 'mcp_snapshot_failed').slice(-1)));

  // --- R8 : documentation ------------------------------------------------
  const doc = lire(path.join(ROOT, 'docs', 'p50-mcp.md'));
  ok('R8 la doc dit ce qui est annulable', /ANNULABLE/.test(doc) && /undo/i.test(doc));
  ok('R8b la doc dit ce qui ne l est pas', /NON ANNULABLE/.test(doc) && /instantan/i.test(doc));

  // --- R9 : module autonome ---------------------------------------------
  const src = lire(path.join(SRC, 'mcpSafety.js'));
  ok('R9 stdlib pure, aucun reseau ajoute',
    !/require\('(http|https|net|dns|tls|child_process)'\)/.test(src) && !/fetch\s*\(/.test(src));
  ok('R9b ASCII', !/[^\x00-\x7F]/.test(src) && !/[^\x00-\x7F]/.test(lire(__filename)));
  ok('R9c l appel passe par l outil mcp_call du registre', !!tools.TOOLS.mcp_call);

  mcp.disconnectAll(null);
  console.log('\nRESULTAT : ' + (n - ko) + ' passed, ' + ko + ' failed');
  process.exit(ko ? 1 : 0);
})().catch((e) => {
  console.log('CRASH : ' + String((e && e.stack) || e).slice(0, 800));
  process.exit(1);
});
