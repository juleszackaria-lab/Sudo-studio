#!/usr/bin/env node
/**
 * E3-2 : MCP (LOCAUX ET DISTANTS) ET SKILLS, PROUVES PAR L'EXECUTION.
 *
 * Ce fichier ne teste pas des interfaces : il installe les exemples livres,
 * demarre un VRAI serveur MCP (processus fils, transport stdio), fait passer
 * une demande par le VRAI agent (sudo-agent/src/loop.js) et lit ce qui sort.
 *
 * Scenario :
 *   1. exemples installes (serveur MCP documents + skill revue-cahier) ;
 *      compteur d'en-tete "1 MCP, 1 skill actif" ;
 *   2. les outils MCP entrent DYNAMIQUEMENT dans "que sais-tu faire ?" ;
 *   3. skill a la demande : nom + une ligne dans le contexte, corps charge
 *      seulement quand il est choisi, jamais plus de 25 % de la fenetre ;
 *   4. petit modele SANS JSON : serveurs numerotes -> outils numerotes ->
 *      arguments champ par champ -> recapitulatif -> autorisation 1/2/3/4 ->
 *      appel reel -> resultat ; 0 appel modele ;
 *   5. autorisation : une fois / cette session / ce projet / jamais ;
 *   6. MCP distant : refus clair en mode etanche, et hors ligne ;
 *   7. robustesse : serveur en panne (crash), delai depasse, reconnexion,
 *      et l'agent CONTINUE ;
 *   8. contexte 4096 : surface compacte, jamais muette.
 *
 * Aucun reseau, aucun modele : le fournisseur est inerte (s'il est appele, le
 * test le signale).
 *
 * ASCII only.
 */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..', '..');
const SRC = path.join(ROOT, 'sudo-agent', 'src');
const mcp = require(path.join(SRC, 'mcp.js'));
const extMod = require(path.join(SRC, 'extensions.js'));
const skillsMod = require(path.join(SRC, 'skills.js'));
const guide = require(path.join(SRC, 'extensionsGuide.js'));
const registry = require(path.join(SRC, 'capabilityRegistry.js'));
const { runTurn } = require(path.join(SRC, 'loop.js'));
const { createLogger } = require(path.join(SRC, 'journal.js'));
const { SessionStore } = require(path.join(SRC, 'store.js'));

let pass = 0;
const fails = [];
function check(nom, ok, detail) {
  if (ok) { pass += 1; console.log('ok - ' + nom); return true; }
  fails.push(nom + (detail ? ' :: ' + detail : ''));
  console.log('FAIL - ' + nom + (detail ? ' :: ' + detail : ''));
  return false;
}
function tmp(p) { return fs.mkdtempSync(path.join(os.tmpdir(), p + '-')); }
const T0 = Date.now();
function etape(nom) { console.log('     [t+' + ((Date.now() - T0) / 1000).toFixed(1) + 's] ' + nom); }
function wait(ms) { return new Promise((r) => setTimeout(r, ms)); }
function plier(s) {
  return String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
}

const HOME = tmp('e32home');
const PROJ = tmp('e32proj');
process.env.SUDO_STUDIO_HOME = HOME;
process.env.SUDO_E32_GUIDE = ''; // guide actif (defaut du produit)

// ---------------------------------------------------------------------------
// 0. Un petit projet documente (les documents que le serveur MCP va fouiller)
// ---------------------------------------------------------------------------
fs.mkdirSync(path.join(PROJ, 'docs'), { recursive: true });
fs.writeFileSync(path.join(PROJ, 'docs', 'stock.md'),
  '# Gestion de stock\n\nLe stock est mis a jour apres chaque vente.\n' +
  'Une vente superieure au stock est refusee.\n\nLe seuil d alerte est de cinq unites.\n');
fs.writeFileSync(path.join(PROJ, 'docs', 'regles.txt'),
  'Regle 1 : une reference produit est unique.\nRegle 2 : le stock ne devient jamais negatif.\n');
fs.writeFileSync(path.join(PROJ, 'README.md'),
  '# Projet de demonstration E3-2\n\nCe projet sert a prouver les extensions.\n');

(async function main() {
  // -------------------------------------------------------------------------
  etape('debut');
  // 1. Installation des exemples livres (script reel)
  // -------------------------------------------------------------------------
  const inst = spawnSync(process.execPath,
    [path.join(ROOT, 'exemples', 'installer.js'), '--home', HOME, '--root', PROJ],
    { encoding: 'utf8' });
  check('exemples : installer.js se termine sans erreur', inst.status === 0,
    'code=' + inst.status + ' err=' + String(inst.stderr || '').slice(0, 200));
  check('exemples : serveur MCP "documents" ecrit dans mcp.json',
    !!mcp.loadConfig(HOME).documents,
    JSON.stringify(mcp.loadConfig(HOME)).slice(0, 160));
  check('exemples : skill "revue-cahier" installe et actif',
    fs.existsSync(path.join(skillsMod.globalDir(HOME), 'revue-cahier', 'SKILL.md')) &&
    skillsMod.listSkills(HOME, PROJ).some((s) => s.name === 'revue-cahier' && s.active));

  // -------------------------------------------------------------------------
  // 2. Compteur d'en-tete + registre des capacites (outils dynamiques)
  // -------------------------------------------------------------------------
  const sum0 = extMod.summary(HOME, PROJ);
  console.log('     compteur : ' + sum0.label);
  check('en-tete : "1 MCP, 1 skill actif"', sum0.mcpEnabled === 1 && sum0.skillsActive === 1 &&
    sum0.label === '1 MCP, 1 skill actif', JSON.stringify(sum0));

  const aide0 = registry.helpText({ home: HOME, root: PROJ });
  check('registre : "que sais-tu faire ?" cite le serveur MCP actif',
    /MCP documents/.test(aide0), aide0.slice(-260));
  check('registre : "que sais-tu faire ?" cite le skill actif',
    /Skill revue-cahier/.test(aide0));

  // -------------------------------------------------------------------------
  // 3. Skill a la demande : description seule, corps borne a 25 % fenetre
  // -------------------------------------------------------------------------
  const skTxt = skillsMod.activeSkillsText(HOME, PROJ);
  check('skill : le contexte ne contient que le nom + une ligne',
    /revue-cahier/.test(skTxt.text) && !/Pieges a eviter/.test(skTxt.text),
    skTxt.text.slice(0, 160));
  const choix = skillsMod.matchSkill(HOME, PROJ, 'relis le cahier des charges et rends les exigences');
  check('skill : le moteur choisit revue-cahier par correspondance',
    !!choix && choix.nom === 'revue-cahier', JSON.stringify(choix));
  const pasChoisi = skillsMod.matchSkill(HOME, PROJ, 'change la couleur du bouton en vert');
  check('skill : aucune correspondance -> aucun skill charge', pasChoisi === null,
    JSON.stringify(pasChoisi));

  // Un gros skill factice pour prouver le plafond de 25 %.
  const gros = path.join(skillsMod.globalDir(HOME), 'gros-skill');
  fs.mkdirSync(gros, { recursive: true });
  fs.writeFileSync(path.join(gros, 'SKILL.md'),
    '---\nname: gros-skill\ndescription: skill volumineux pour verifier le plafond\n---\n' +
    ('Ligne de procedure tres longue pour remplir le fichier.\n'.repeat(600)));
  skillsMod.setActive(HOME, PROJ, 'global', 'gros-skill', true);
  const chargeGros = skillsMod.loadSkillPourTache(HOME, PROJ, 'gros-skill', { fenetreJetons: 4096 });
  const budget4096 = Math.floor(4096 * 0.25 * 4);
  console.log('     4096 jetons -> budget skill ' + chargeGros.budget + ' caracteres (25 % = ' +
    budget4096 + '), texte ' + chargeGros.text.length);
  check('skill : budget = 25 % de la fenetre (4096 -> ' + budget4096 + ')',
    chargeGros.budget === budget4096, String(chargeGros.budget));
  check('skill : texte borne au budget et marque tronque',
    chargeGros.tronque === true && chargeGros.text.length <= budget4096 + 40,
    'len=' + chargeGros.text.length);
  skillsMod.setActive(HOME, PROJ, 'global', 'gros-skill', false);
  fs.rmSync(gros, { recursive: true, force: true });

  // -------------------------------------------------------------------------
  etape('avant mcp local');
  // 4. Serveur MCP stdio REEL : branchement, outils, appel
  // -------------------------------------------------------------------------
  const outils = await mcp.listTools(HOME, 'documents');
  console.log('     outils du serveur : ' + outils.map((o) => o.name).join(', '));
  check('MCP local : branchement stdio + tools/list reel',
    outils.length === 2 && outils.some((o) => o.name === 'chercher_documents'), String(outils.length));

  const appelDirect = await mcp.callTool(HOME, 'documents', 'chercher_documents',
    { requete: 'stock', limite: 3 });
  check('MCP local : appel reel -> lignes du projet',
    appelDirect.ok && /docs\/stock\.md:3/.test(appelDirect.text), String(appelDirect.text).slice(0, 160));

  // Le registre connait maintenant les outils du serveur (enregistrement dynamique).
  const aide1 = registry.helpText({ home: HOME, root: PROJ });
  check('registre : les outils MCP apparaissent apres branchement',
    /chercher_documents/.test(aide1), aide1.slice(-220));

  // -------------------------------------------------------------------------
  // 5. Le petit modele : parcours numerote complet, SANS JSON
  // -------------------------------------------------------------------------
  const journal = [];
  const log = {
    info: (msg, meta) => journal.push('info ' + msg + ' ' + JSON.stringify(meta || {})),
    warn: (msg, meta) => journal.push('warn ' + msg + ' ' + JSON.stringify(meta || {})),
    debug: () => {},
  };
  const SESS = 'e32-guide';
  const d = guide.demarrer(HOME, { prompt: 'cherche dans les documents du projet le mot stock', sessionId: SESS });
  check('guide : la demande propose les serveurs en choix numerotes',
    d.demarre && /1\. MCP documents \(local\)/.test(d.texte), (d.texte || '').slice(0, 120));
  console.log('--- proposition ---');
  console.log(d.texte);

  let etat = d.etat;
  const r2 = await guide.repondre(HOME, PROJ, etat, '1', { log, corr: 'e32' });
  etat = r2.etat;
  check('guide : "1" -> outils du serveur, numerotes',
    r2.ok && /1\. chercher_documents/.test(r2.texte), (r2.texte || '').slice(0, 120));
  console.log('--- outils ---');
  console.log(r2.texte);

  const r3 = await guide.repondre(HOME, PROJ, etat, '1', { log, corr: 'e32' });
  etat = r3.etat;
  check('guide : "1" -> premier champ du schema (requete, obligatoire)',
    r3.ok && /Champ 1\/2 : requete \(string, obligatoire\)/.test(r3.texte), (r3.texte || '').slice(0, 140));
  console.log('--- champ 1 ---');
  console.log(r3.texte);

  const r4 = await guide.repondre(HOME, PROJ, etat, 'stock', { log, corr: 'e32' });
  etat = r4.etat;
  check('guide : valeur saisie -> champ suivant (limite, facultatif)',
    r4.ok && /Champ 2\/2 : limite \(integer, facultatif\)/.test(r4.texte), (r4.texte || '').slice(0, 140));

  const r5 = await guide.repondre(HOME, PROJ, etat, '3', { log, corr: 'e32' });
  etat = r5.etat;
  check('guide : valeur saisie -> recapitulatif + autorisation 1/2/3/4',
    r5.ok && /Serveur : documents/.test(r5.texte) && /Outil : chercher_documents/.test(r5.texte) &&
    /Arguments : requete=stock, limite=3/.test(r5.texte) && /1\. une fois/.test(r5.texte),
    (r5.texte || '').slice(0, 200));
  console.log('--- recapitulatif ---');
  console.log(r5.texte);

  const r6 = await guide.repondre(HOME, PROJ, etat, '3', { log, corr: 'e32' });
  check('guide : "3" (ce projet) -> execution et resultat reel',
    r6.ok && r6.execute === true && /docs\/stock\.md:3/.test(r6.texte),
    (r6.texte || '').slice(0, 200));
  console.log('--- resultat ---');
  console.log(r6.texte);

  check('guide : la regle de portee "ce projet" est enregistree',
    guide.porteeServeur(HOME, 'documents') === 'project', String(guide.porteeServeur(HOME, 'documents')));
  check('journal : serveur, outil, arguments et duree traces',
    journal.some((l) => /appel prepare/.test(l) && /"serveur":"documents"/.test(l)) &&
    journal.some((l) => /appel reussi/.test(l) && /"outil":"chercher_documents"/.test(l)),
    journal.slice(-4).join(' | ').slice(0, 300));
  const audit = fs.existsSync(extMod.auditFile(HOME)) ? fs.readFileSync(extMod.auditFile(HOME), 'utf8') : '';
  check('audit : l appel est ecrit sur disque (serveur/outil/code)',
    /"server":"documents"/.test(audit) && /"tool":"chercher_documents"/.test(audit) && /"code":"ok"/.test(audit),
    audit.split('\n').slice(-2).join(' ').slice(0, 240));

  // -------------------------------------------------------------------------
  // 6. Autorisation deja accordee : plus de question, appel direct
  // -------------------------------------------------------------------------
  const d2 = guide.demarrer(HOME, { prompt: 'cherche dans les documents le mot reference', sessionId: 'e32-guide-2' });
  let e2 = d2.etat;
  e2 = (await guide.repondre(HOME, PROJ, e2, '1', { log, corr: 'e32' })).etat;
  e2 = (await guide.repondre(HOME, PROJ, e2, '1', { log, corr: 'e32' })).etat;
  e2 = (await guide.repondre(HOME, PROJ, e2, 'reference', { log, corr: 'e32' })).etat;
  const rFin = await guide.repondre(HOME, PROJ, e2, '-', { log, corr: 'e32' });
  check('permissions : portee "ce projet" -> execution sans redemander',
    rFin.ok && rFin.execute === true && /regles\.txt:1/.test(rFin.texte), (rFin.texte || '').slice(0, 160));

  // -------------------------------------------------------------------------
  // 7. "jamais" : refus definitif, message clair, aucun demarrage
  // -------------------------------------------------------------------------
  // On efface l'autorisation de projet : le guide doit donc redemander.
  fs.rmSync(guide.autorisationsFile(HOME), { force: true });
  const d3 = guide.demarrer(HOME, { prompt: 'cherche dans les documents le mot vente', sessionId: 'e32-guide-3' });
  let e3 = d3.etat;
  e3 = (await guide.repondre(HOME, PROJ, e3, '1', { log, corr: 'e32' })).etat;
  e3 = (await guide.repondre(HOME, PROJ, e3, '1', { log, corr: 'e32' })).etat;
  e3 = (await guide.repondre(HOME, PROJ, e3, 'vente', { log, corr: 'e32' })).etat;
  e3 = (await guide.repondre(HOME, PROJ, e3, '-', { log, corr: 'e32' })).etat;
  const rRefus = await guide.repondre(HOME, PROJ, e3, '4', { log, corr: 'e32' });
  check('permissions : "jamais" -> refus dit en francais',
    rRefus.ok && /refuse \(choix "jamais"\)/.test(rRefus.texte || ''), (rRefus.texte || '').slice(0, 160));
  check('permissions : "jamais" est persistant', guide.estRefuse(HOME, 'documents') === true);
  const d4 = guide.demarrer(HOME, { prompt: 'cherche les documents sur le stock', sessionId: 'e32-guide-4' });
  const rApres = await guide.repondre(HOME, PROJ, d4.etat, '1', { log, corr: 'e32' });
  check('permissions : un serveur refuse n est plus propose a l execution',
    /refuse definitivement/.test(rApres.texte || ''), (rApres.texte || '').slice(0, 160));
  fs.rmSync(guide.refusFile(HOME), { force: true });

  // -------------------------------------------------------------------------
  etape('avant distant');
  // 8. MCP distant : mode etanche et hors ligne (messages clairs)
  // -------------------------------------------------------------------------
  const serveurs = mcp.loadConfig(HOME);
  serveurs.distant = { transport: 'http', url: 'https://mcp.exemple.test/rpc', timeoutMs: 2000 };
  mcp.saveConfig(HOME, serveurs);
  mcp.setSealedProbe(() => true);
  const pre1 = await mcp.remotePreflight(HOME, 'distant', serveurs.distant);
  console.log('     etanche : ' + pre1.error);
  check('distant : mode etanche -> refus clair, aucune connexion',
    pre1.ok === false && pre1.code === 'sealed' && /mode etanche est actif/.test(pre1.error));
  let errSealed = null;
  try { await mcp.listTools(HOME, 'distant'); } catch (e) { errSealed = e; }
  check('distant : le branchement echoue avec le meme message francais',
    !!errSealed && errSealed.code === 'sealed' && /mode etanche/.test(String(errSealed.message)));

  mcp.setSealedProbe(() => false);
  mcp.setNetProbe(async () => false);
  const pre2 = await mcp.remotePreflight(HOME, 'distant', serveurs.distant);
  console.log('     hors ligne : ' + pre2.error);
  check('distant : sans Internet -> refus clair (et les locaux continuent)',
    pre2.ok === false && pre2.code === 'offline' && /aucune connexion Internet/.test(pre2.error));

  // avec Internet simule, le distant n'est plus refuse par le garde : il part
  // vers l'URL et echoue sur le reseau du bac a sable (message francais).
  mcp.setNetProbe(async () => true);
  const pre3 = await mcp.remotePreflight(HOME, 'distant', serveurs.distant);
  check('distant : Internet + mode normal -> le garde laisse passer', pre3.ok === true);
  let errDistant = null;
  try { await mcp.listTools(HOME, 'distant'); } catch (e) { errDistant = e; }
  check('distant : l echec reseau est rendu sans bloquer (erreur, pas de crash)',
    !!errDistant && /MCP|fetch|ENOTFOUND|EAI_AGAIN|timeout|socket/i.test(String(errDistant.message)),
    String(errDistant && errDistant.message).slice(0, 120));
  delete serveurs.distant;
  mcp.saveConfig(HOME, serveurs);
  mcp.setNetProbe(null);
  mcp.setSealedProbe(null);

  // -------------------------------------------------------------------------
  etape('avant robustesse');
  // 9. Robustesse : serveur en panne, delai depasse, reconnexion
  // -------------------------------------------------------------------------
  mcp.disconnectAll(null);
  const serveurs2 = mcp.loadConfig(HOME);
  serveurs2.casse = { transport: 'stdio', command: process.execPath,
    args: ['-e', 'process.exit(3)'] };
  serveurs2.muet = { transport: 'stdio', command: process.execPath,
    args: ['-e', 'process.stdin.resume();'], timeoutMs: 700 }; // lit, ne repond jamais
  mcp.saveConfig(HOME, serveurs2);
  mcp.allowServer(HOME, 'casse', '*');
  mcp.allowServer(HOME, 'muet', '*');

  let errCasse = null;
  try { await mcp.listTools(HOME, 'casse'); } catch (e) { errCasse = e; }
  check('panne : un serveur qui meurt ne bloque pas (erreur remontee)',
    !!errCasse, String(errCasse && errCasse.message).slice(0, 120));

  const dPanne = guide.demarrer(HOME, {
    prompt: 'cherche dans les documents du projet', sessionId: 'e32-panne' });
  // on force la proposition vers le serveur "casse" en le mettant en premier
  const etatPanne = dPanne.etat;
  etatPanne.propositions = [{ nom: 'casse', outils: [] }];
  const rPanne = await guide.repondre(HOME, PROJ, etatPanne, '1', { log, corr: 'e32' });
  console.log('     panne : ' + (rPanne.texte || '').slice(0, 160));
  check('panne : message francais, le travail continue (pas d exception)',
    rPanne.ok === true && rPanne.panne === true && /n a pas repondu/.test(rPanne.texte || ''));

  const t0 = Date.now();
  let errDelai = null;
  try {
    await mcp.callTool(HOME, 'muet', 'peu_importe', {}, { timeoutMs: 800 });
    errDelai = null;
  } catch (e) { errDelai = e; }
  const msDelai = Date.now() - t0;
  check('panne : un serveur muet rend la main (delai depasse, pas de blocage)',
    !!errDelai && msDelai < 6000, 'ms=' + msDelai + ' err=' + String(errDelai && errDelai.message).slice(0, 90));

  // Reconnexion : le serveur documents repond encore apres tous ces echecs.
  mcp.disconnectAll(null);
  const reout = await mcp.listTools(HOME, 'documents');
  check('reconnexion : le serveur sain redemarre et repond', reout.length === 2, String(reout.length));
  const reCall = await mcp.callTool(HOME, 'documents', 'lister_documents', {});
  check('reconnexion : un appel reel repasse apres les pannes',
    reCall.ok && /docs\/stock\.md/.test(reCall.text), String(reCall.text).slice(0, 120));
  delete serveurs2.casse; delete serveurs2.muet;
  mcp.saveConfig(HOME, serveurs2);

  // -------------------------------------------------------------------------
  etape('avant loop');
  // 10. L'AGENT, de bout en bout : 0 appel modele, guide numerote
  // -------------------------------------------------------------------------
  const logsDir = path.join(HOME, 'logs');
  const logger = createLogger({ logsDir, component: 'agent' });
  const store = new SessionStore({ dir: path.join(HOME, 'store') });
  const sess = store.create({ title: 'e32', projectRoot: PROJ });
  let appelsModele = 0;
  const provider = {
    type: 'local', model: 'jamais-appele', baseUrl: 'http://127.0.0.1:1',
    chat: async () => { appelsModele += 1; throw new Error('le modele ne doit pas etre appele'); },
  };
  const runs = new Map();
  const toolsCtx = { home: HOME, sessionRules: new Map(), pending: new Map(), waiters: new Map() };
  const events = [];
  // Profil PETIT : c'est le seul qui prend le chemin des choix numerotes.
  const tour = async (prompt) => runTurn({
    store, sessionId: sess.id, prompt, corr: 'e32', provider, toolsCtx, runs, log: logger,
    profile: 'petit', extensionsGuide: true,
    onEvent: (e) => { try { events.push(e); } catch (_) {} },
    preProbe: { ok: true, models: ['jamais-appele'] },
  });

  const t1 = await tour('cherche dans les documents du projet le mot stock');
  check('agent : la demande ouvre le guide numerote (0 appel modele)',
    t1.modelCalls === 0 && /1\. MCP documents/.test(String(t1.text || '')), String(t1.text).slice(0, 120));
  const t2 = await tour('1');
  console.log('     t2 = ' + JSON.stringify(String(t2.text || '').slice(0, 200)) + ' model=' + t2.model + ' code=' + t2.code);
  check('agent : "1" liste les outils sans modele',
    t2.modelCalls === 0 && /1\. chercher_documents/.test(String(t2.text || '')));
  const t3 = await tour('1');
  check('agent : "1" demande le premier champ',
    t3.modelCalls === 0 && /Champ 1\/2 : requete/.test(String(t3.text || '')));
  const t4 = await tour('stock');
  check('agent : la valeur remplit le champ et passe au suivant',
    t4.modelCalls === 0 && /Champ 2\/2 : limite/.test(String(t4.text || '')));
  const t5 = await tour('-');
  check('agent : "-" garde la valeur par defaut puis demande l autorisation',
    t5.modelCalls === 0 && /limite=5/.test(String(t5.text || '')) && /1\. une fois/.test(String(t5.text || '')),
    String(t5.text).slice(0, 200));
  const t6 = await tour('1');
  console.log('--- reponse finale de l agent ---');
  console.log(String(t6.text || '').slice(0, 400));
  check('agent : "1" execute l outil MCP et rend le resultat reel',
    t6.modelCalls === 0 && /docs\/stock\.md:3/.test(String(t6.text || '')) &&
    /Resultat de MCP documents\/chercher_documents/.test(String(t6.text || '')),
    String(t6.text).slice(0, 200));
  check('agent : le fournisseur n a JAMAIS ete appele', appelsModele === 0, 'appels=' + appelsModele);
  const fin = store.get(sess.id);
  const dernier = fin.messages[fin.messages.length - 1];
  check('panneau : le resultat est le dernier message de la conversation',
    /docs\/stock\.md:3/.test(String(dernier && dernier.content)), String(dernier && dernier.content).slice(0, 120));
  const evt = events.filter((e) => e.type === 'turn.done' && e.extension);
  check('panneau : le tour porte l extension utilisee (serveur, outil, duree)',
    evt.length === 1 && evt[0].extension.serveur === 'documents' &&
    evt[0].extension.outil === 'chercher_documents', JSON.stringify(evt[0] && evt[0].extension));
  let journalAgent = '';
  try { journalAgent = fs.readFileSync(path.join(logsDir, 'agent.log'), 'utf8'); } catch (_) {}
  check('journal agent : l appel reel y est ecrit',
    /extension sans modele/.test(journalAgent) && /extension_appel/.test(journalAgent),
    journalAgent.split('\n').filter((l) => /extension/.test(l)).slice(-2).join(' ').slice(0, 240));

  // -------------------------------------------------------------------------
  etape('avant 4096');
  // 11. Contexte 4096 : surface compacte, et motif d omission explicite
  // -------------------------------------------------------------------------
  const ancienCtx = process.env.SUDO_AGENT_CTX_TOKENS;
  process.env.SUDO_AGENT_CTX_TOKENS = '4096';
  try {
    const compact = extMod.compactSurface(HOME, PROJ, 480);
    check('4096 : surface compacte (MCP et skill nommes, descriptions tronquees)',
      /MCP: documents/.test(compact.text) && /SKILLS: revue-cahier/.test(compact.text) &&
      compact.text.length <= 480, compact.text.slice(0, 160));
    // et quand il n y a vraiment rien, le journal doit dire POURQUOI.
    // Le tour tourne dans un processus fils coupe court : la ligne cherchee
    // est ecrite AVANT tout appel au modele (elle documente le contexte).
    const HOME_VIDE = tmp('e32vide');
    const script = path.join(HOME_VIDE, 'tour.js');
    fs.writeFileSync(script, [
      "'use strict';",
      "const path = require('path');",
      "const SRC = " + JSON.stringify(SRC) + ";",
      "const { runTurn } = require(path.join(SRC, 'loop.js'));",
      "const { createLogger } = require(path.join(SRC, 'journal.js'));",
      "const { SessionStore } = require(path.join(SRC, 'store.js'));",
      "const HOME = " + JSON.stringify(HOME_VIDE) + ";",
      "const PROJ = " + JSON.stringify(PROJ) + ";",
      "const log = createLogger({ logsDir: path.join(HOME, 'logs'), component: 'agent' });",
      "const store = new SessionStore({ dir: path.join(HOME, 'store') });",
      "const s = store.create({ title: 'vide', projectRoot: PROJ });",
      "runTurn({ store, sessionId: s.id, prompt: 'bonjour', corr: 'e32v',",
      "  provider: { type: 'local', model: 'x', baseUrl: 'http://127.0.0.1:1' },",
      "  toolsCtx: { home: HOME, sessionRules: new Map(), pending: new Map(), waiters: new Map() },",
      "  runs: new Map(), log, onEvent: () => {}, preProbe: { ok: true, models: ['x'] } })",
      "  .then(() => process.exit(0)).catch(() => process.exit(0));",
    ].join('\n'));
    const env = Object.assign({}, process.env, { SUDO_AGENT_CTX_TOKENS: '4096' });
    spawnSync(process.execPath, [script], { encoding: 'utf8', timeout: 6000, env });
    let j2 = '';
    try { j2 = fs.readFileSync(path.join(HOME_VIDE, 'logs', 'agent.log'), 'utf8'); } catch (_) {}
    check('4096 : sans extension, le journal dit pourquoi (raison explicite)',
      /extensions omises : aucune extension active/.test(j2) && /raison=aucune extension configuree/.test(j2),
      j2.split('\n').filter((l) => /extensions/.test(l)).join(' ').slice(0, 220));
  } finally {
    if (ancienCtx === undefined) delete process.env.SUDO_AGENT_CTX_TOKENS;
    else process.env.SUDO_AGENT_CTX_TOKENS = ancienCtx;
  }

  // -------------------------------------------------------------------------
  // Bilan
  // -------------------------------------------------------------------------
  mcp.disconnectAll(null);
  console.log('');
  console.log('RESULTAT : ' + pass + ' passed, ' + fails.length + ' failed');
  if (fails.length) {
    for (const f of fails) console.log('  FAIL ' + f);
    process.exit(1);
  }
  process.exit(0);
})().catch((e) => {
  console.log('CRASH du test : ' + String((e && e.stack) || e).slice(0, 1200));
  process.exit(1);
});
