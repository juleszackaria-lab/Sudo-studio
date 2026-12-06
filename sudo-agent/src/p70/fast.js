'use strict';
/**
 * P70-B5..B9 : chemin RAPIDE, SANS MODELE, pour les operations de base.
 *
 *   supprimer, lire/afficher, lister, creer (contenu fourni litteralement),
 *   renommer, deplacer, copier.
 *
 * Regles tenues ici :
 *   - 0 appel modele (compte et affiche) ;
 *   - resolution deterministe, UNIQUE ; plusieurs candidats -> on demande ;
 *   - approbation affichee avant toute suppression, verification sur le disque
 *     apres, point de retour disponible ;
 *   - le texte rendu est un RAPPORT, pas une parole de modele.
 *
 * ASCII only.
 */
const fs = require('fs');
const path = require('path');
const intentMod = require('./intent');
const paths = require('./paths');
const ops = require('./ops');
const verified = require('./verified');
const timing = require('./timing');
// E1-1 : le registre des capacites est la source unique de ce que le moteur sait
// faire ; " que sais-tu faire ? " est genere depuis lui.
const registry = require('../capabilityRegistry');

const MAX_READ_BYTES = 60000;
const MAX_LIST = 200;

// Etat court du chemin rapide, par session :
//   PENDING  : une suppression attend l'accord de l'operateur ;
//   LAST_CKPT: le dernier point de retour, pour "annule le run".
const PENDING = new Map();
const PENDING_REST = new Map();   // sous-taches qui restent apres une approbation
const LAST_CKPT = new Map();
// E1-1 : un run peut supprimer PLUSIEURS cibles ("supprime .github, puis docs").
// "annule le run" doit restaurer l arborescence a l identique, donc TOUS les
// points de retour du run, du plus recent au plus ancien.
const RUN_CKPTS = new Map();   // sid -> [{ dir, manifest, rel, turn }]
// P72-T3 : "annule le run" annule LE RUN, pas toute la session. Un tour = une
// consigne ; une reponse "oui"/"non"/"annule" reste dans le tour en cours. Sans
// ce marquage, annuler la suppression du .github restaurait aussi le fichier
// supprime au tour precedent : l arborescence n etait plus identique.
let TURN_SEQ = 0;
const TURN_OF = new Map();     // sid -> numero du tour courant
function turnOf(sid, prompt) {
  const txt = String(prompt || '');
  const suite = CONFIRM_RE.test(txt) || CANCEL_RE.test(txt) || UNDO_RE.test(txt);
  if (!suite || !TURN_OF.has(sid)) TURN_OF.set(sid, ++TURN_SEQ);
  return TURN_OF.get(sid);
}
function rememberCkpt(sid, dir, manifest) {
  if (!dir || !manifest) return;
  const cur = RUN_CKPTS.get(sid) || [];
  cur.push({ dir, manifest, rel: manifest.rel, turn: TURN_OF.get(sid) || 0 });
  RUN_CKPTS.set(sid, cur);
  LAST_CKPT.set(sid, { dir, manifest, turn: TURN_OF.get(sid) || 0 });
}
const PROTECT_CONFIRM_RE = /\b(je confirme|confirme la suppression|je confirme la suppression)\b/i;
// E1-1 : une CONFIRMATION est un mot SEUL ("oui", "ok", "supprime"...). Avant,
// "supprime .git" etait pris pour la confirmation de la suppression precedente :
// le moteur re-supprimait la cible precedente ("Rien a supprimer : docs") au lieu
// de traiter la nouvelle demande.
const CONFIRM_RE = /^\s*(oui|ok|d'accord|daccord|vas[- ]?y|go|confirme|je confirme|yes|confirm|supprime)[\s.!,]*$/i;
const CANCEL_RE = /^\s*(non|annule|cancel|stop|abandonne)\b/i;
const UNDO_RE = /\b(annule le run|annuler le run|undo|restaure|restaurer)\b/i;

function report(status, text, extra) {
  const out = Object.assign({ handled: true, status, modelCalls: 0,
    text: verified.resultLine(status, text) }, extra || {});
  return out;
}

function choiceReport(res, op) {
  const lines = ['Je ne choisis pas a votre place : ' + res.candidates.length + ' cibles correspondent.'];
  res.candidates.forEach((c, i) => lines.push('  ' + (i + 1) + '. ' + c));
  return report('EN_ATTENTE', lines.join('\n') + '\nRepondez par le numero, ou donnez le chemin complet.', {
    needsChoice: true, candidates: res.candidates, op,
  });
}

function absentReport(res, op) {
  const s = (res.suggestions || []);
  const lines = ['"' + String(res.target || '?') + '" n\'existe pas dans le projet.'];
  if (s.length) lines.push('Fichiers proches : ' + s.join(', '));
  return report('ECHEC', lines.join(' '), { op, suggestions: s });
}

function doRead(root, rel, abs) {
  let st;
  try { st = fs.statSync(abs); } catch (e) { return report('ECHEC', 'Lecture impossible : ' + e.message); }
  if (st.isDirectory()) {
    const names = fs.readdirSync(abs).slice(0, MAX_LIST);
    return report('TERMINE', '"' + rel + '" est un dossier (' + names.length + ' entrees) : ' + names.join(', '),
      { facts: { deleted: [], created: [], modified: [] }, toolCall: { tool: 'read', target: rel, ok: true, code: 'ok' } });
  }
  const buf = fs.readFileSync(abs);
  const txt = buf.slice(0, MAX_READ_BYTES).toString('utf8');
  const trunc = buf.length > MAX_READ_BYTES;
  return report('TERMINE', 'Contenu de "' + rel + '"' + (trunc ? ' (tronque a ' + MAX_READ_BYTES + ' octets)' : '') +
    ' :\n' + txt, { facts: { deleted: [], created: [], modified: [] }, bytes: buf.length,
      toolCall: { tool: 'read', target: rel, ok: true, code: 'ok' } });
}

function doList(root, rel, abs) {
  const base = abs || root;
  let entries = [];
  try { entries = fs.readdirSync(base, { withFileTypes: true }); }
  catch (e) { return report('ECHEC', 'Listing impossible : ' + e.message); }
  const lines = entries.slice(0, MAX_LIST).map((e) => (e.isDirectory() ? e.name + '/' : e.name));
  const where = rel || '.';
  return report('TERMINE', 'Contenu de "' + where + '" (' + entries.length + ') : ' + lines.join(', '),
    { facts: { deleted: [], created: [], modified: [] }, entries: lines.length,
      toolCall: { tool: 'list', target: where, ok: true, code: 'ok' } });
}

function doCreateFile(root, rel, abs, content) {
  if (content === null || content === undefined || !String(content).trim()) {
    return report('EN_ATTENTE', 'Quel contenu mettre dans "' + rel + '" ? ' +
      'Donnez-le texte (je n\'invente pas le contenu), ou utilisez un bloc de code.',
    { needsContent: true });
  }
  if (fs.existsSync(abs)) {
    return report('EN_ATTENTE', '"' + rel + '" existe deja. Ecraser, ou donner un autre nom ?',
      { needsApproval: true });
  }
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, String(content), 'utf8');
  const there = fs.existsSync(abs) && fs.statSync(abs).size > 0;
  const facts = { deleted: [], created: there ? [rel] : [], modified: [] };
  return report(there ? 'TERMINE' : 'ECHEC',
    there ? 'Cree : "' + rel + '" est sur le disque (' + fs.statSync(abs).size + ' octets, verifie).'
          : 'ECHEC : "' + rel + '" n\'est pas sur le disque apres la creation.', { facts });
}

function doCreateDir(root, rel, abs) {
  if (fs.existsSync(abs)) return report('TERMINE', 'Le dossier "' + rel + '" existe deja (rien a faire).', { alreadyDone: true });
  fs.mkdirSync(abs, { recursive: true });
  const there = fs.existsSync(abs) && fs.statSync(abs).isDirectory();
  return report(there ? 'TERMINE' : 'ECHEC',
    there ? 'Cree : le dossier "' + rel + '" existe sur le disque (verifie).' : 'ECHEC : dossier absent apres creation.');
}

function doRename(root, fromAbs, fromRel, toAbs, toRel, copyOnly) {
  if (!fs.existsSync(fromAbs)) return report('ECHEC', '"' + fromRel + '" n\'existe pas.');
  if (fs.existsSync(toAbs)) return report('EN_ATTENTE', '"' + toRel + '" existe deja : je n\'ecrase pas sans votre accord.');
  fs.mkdirSync(path.dirname(toAbs), { recursive: true });
  if (copyOnly) fs.cpSync(fromAbs, toAbs, { recursive: true });
  else fs.renameSync(fromAbs, toAbs);
  const destOk = fs.existsSync(toAbs);
  const srcGone = copyOnly ? true : !fs.existsSync(fromAbs);
  const ok = destOk && srcGone;
  const facts = { deleted: (!copyOnly && srcGone) ? [fromRel] : [], created: destOk ? [toRel] : [], modified: [] };
  return report(ok ? 'TERMINE' : 'ECHEC',
    ok ? (copyOnly ? 'Copie : "' + fromRel + '" -> "' + toRel + '" (verifie).'
                   : 'Renomme : "' + fromRel + '" -> "' + toRel + '" (verifie).')
       : 'ECHEC : operation non confirmee sur le disque.', { facts });
}


// ---------------------------------------------------------------------------
// E1-2 : CORRECTION DETERMINISTE proposee par l'audit (entrees manquantes dans
// .gitignore). Le contenu est calcule par le moteur (biz.mkignorePlan) ; rien
// n'est ecrit sans approbation, et le diff est joint a la demande.
const GI_FIX_RE = /\bgitignore\b/i;
function isGitignoreFix(prompt) {
  const t = String(prompt || '');
  if (!GI_FIX_RE.test(t)) return false;
  return /\b(corrige|corriger|repare|reparer|complete|completer|ajoute|ajouter|fix|add|applique|appliquer)\b/i.test(t);
}

function doGitignoreFix(input) {
  const root = input.root;
  const biz = require('../biz');
  let plan = null;
  try { plan = biz.mkignorePlan(root); } catch (e) {
    return report('ECHEC', 'gitignore : ' + String((e && e.message) || e).slice(0, 120));
  }
  if (!plan || !plan.ok) return report('ECHEC', 'gitignore : ' + String((plan && plan.error) || 'analyse impossible'));
  if (!plan.added.length) {
    return report('TERMINE', 'Le .gitignore contient deja toutes les entrees attendues (' +
      (plan.stacks.join('+') || 'base') + '). Rien a ajouter.', { alreadyDone: true });
  }
  const diff = plan.added.map((l) => '+' + l).join('\n');
  const summary = 'Ajouter ' + plan.added.length + ' entree(s) au .gitignore (' +
    (plan.stacks.join('+') || 'base') + ') : ' + plan.added.slice(0, 6).join(', ') +
    (plan.added.length > 6 ? '...' : '');
  const request = { id: 'gi-' + input.sessionId + '-' + Date.now(), tool: 'mkignore',
    summary: summary, pattern: { text: '.gitignore' }, diff: diff };
  if (input.approve === true) {
    const r = biz.mkignore(root);
    const there = fs.existsSync(path.join(root, '.gitignore'));
    const facts = { deleted: [], created: [], modified: there ? ['.gitignore'] : [] };
    return report(r.ok && there ? 'TERMINE' : 'ECHEC',
      r.ok && there
        ? 'Applique : ' + r.added.length + ' entree(s) ajoutee(s) au .gitignore (verifie sur le disque).'
        : 'ECHEC : le .gitignore n a pas ete modifie.',
      { facts, diff: diff, checkpoint: null });
  }
  if (input.engineApproval) {
    PENDING.set(input.sessionId, { gitignore: true, root: root, ts: Date.now() });
    return { handled: true, needsEngineApproval: true, status: 'EN_ATTENTE', modelCalls: 0,
      intention: 'audit', text: verified.resultLine('EN_ATTENTE', summary),
      request: request, hold: { kind: 'gitignore', root: root, sessionId: input.sessionId, diff: diff }, diff: diff };
  }
  PENDING.set(input.sessionId, { gitignore: true, root: root, ts: Date.now() });
  return report('EN_ATTENTE', summary + '\n' + diff +
    '\nRepondez "oui" pour appliquer, "non" pour annuler.', { needsApproval: true, diff: diff });
}

/**
 * Traite une consigne si elle est une operation de base.
 * Renvoie {handled:false, why} sinon (le tour continue normalement).
 */
function tryHandle(input) {
  input = input || {};
  const t = timing.start();
  const prompt = String(input.prompt || '');
  const sid = input.sessionId || 'session';
  // P72-T3 : chaque consigne ouvre un tour (les suites de dialogue restent dans
  // le meme tour) : "annule le run" ne remonte pas plus loin.
  turnOf(sid, prompt);

  // E1-1 : capacites SANS cible (aide, annulation, reprise). Reconnues par le
  // registre, traitees ici, 0 appel modele.
  const tless = registry.matchTargetless(prompt);
  if (tless === 'help') {
    return report('TERMINE', registry.helpText({ home: input.home || null, root: input.root || null }),
      { capability: 'help', timing: t.finish(), modelCalls: 0 });
  }
  if (tless === 'resume') {
    const last = LAST_CKPT.get(sid);
    return report('TERMINE',
      last
        ? 'Reprise : le dernier point de retour connu est "' + (last.manifest && last.manifest.rel) +
          '". Dites "annule le run" pour le restaurer, ou donnez la prochaine operation.'
        : 'Rien a reprendre : aucun run interrompu ni point de retour pour cette session.',
      { capability: 'resume' });
  }

  // E1-2 : correction deterministe du .gitignore (proposee par l'audit).
  if (isGitignoreFix(prompt)) {
    const out = doGitignoreFix({ root: input.root, sessionId: sid,
      approve: !!input.approve, engineApproval: !!input.engineApproval });
    out.timing = t.finish();
    return out;
  }

  // P70-B7 : "annule le run" restaure la derniere cible supprimee.
  if (UNDO_RE.test(prompt)) {
    const pile = (RUN_CKPTS.get(sid) || []).slice();
    const last = LAST_CKPT.get(sid);
    if (!pile.length && !last) return report('ECHEC', 'Aucun point de retour pour cette session : rien a annuler.');
    // P72-T3 : seulement les cibles du DERNIER tour (une consigne peut en
    // supprimer plusieurs : elles sont annulees ensemble).
    const turnMax = pile.reduce((m, c) => Math.max(m, c.turn || 0), 0);
    const duTour = pile.filter((c) => (c.turn || 0) === turnMax);
    const cibles = duTour.length ? duTour.slice()
      : (last ? [{ dir: last.dir, manifest: last.manifest }] : []);
    const faits = [];
    const echecs = [];
    // Du plus recent au plus ancien : on remet l arborescence dans son etat d avant.
    for (let i = cibles.length - 1; i >= 0; i -= 1) {
      try {
        const r = ops.restore(cibles[i].dir);
        if (r.ok) faits.push(r.rel); else echecs.push(r.rel);
      } catch (e) {
        echecs.push(String((cibles[i].manifest && cibles[i].manifest.rel) || '?'));
      }
    }
    // On ne retire de la pile que les cibles restaurees : les tours precedents
    // restent annulables un par un, et LAST_CKPT suit ce qui reste.
    const restants = pile.filter((c) => cibles.indexOf(c) === -1);
    if (restants.length) {
      RUN_CKPTS.set(sid, restants);
      const dernier = restants[restants.length - 1];
      LAST_CKPT.set(sid, { dir: dernier.dir, manifest: dernier.manifest, turn: dernier.turn });
    } else {
      RUN_CKPTS.delete(sid);
      LAST_CKPT.delete(sid);
    }
    const liste = faits.length ? ('"' + faits.join('", "') + '"') : 'aucune cible';
    return report(echecs.length ? 'PARTIEL' : 'TERMINE',
      echecs.length
        ? 'Restauration PARTIELLE : ' + faits.length + ' cible(s) restauree(s) (' + liste + '), ' +
          echecs.length + ' en echec (' + echecs.join(', ') + '). Verifie sur le disque.'
        : 'Annule : ' + faits.length + ' cible(s) restauree(s) (' + liste + ') et verifiee(s) sur le disque.',
      { facts: { deleted: [], created: [], modified: [], restored: faits }, capability: 'undo' });
  }

  // P70-B7 : la reponse a l'approbation est traitee SANS modele.
  const pend = PENDING.get(sid);
  // E1-1 : une cible PROTEGEE (.git, node_modules) exige une confirmation
  // DISTINCTE de l approbation ordinaire : un "oui" ne suffit pas.
  // E1-2 : "oui" applique une correction .gitignore en attente.
  if (pend && pend.gitignore && CONFIRM_RE.test(prompt)) {
    PENDING.delete(sid);
    const out = doGitignoreFix({ root: pend.root || input.root, sessionId: sid, approve: true });
    out.timing = t.finish();
    return out;
  }
  if (pend && pend.gitignore && CANCEL_RE.test(prompt)) {
    PENDING.delete(sid);
    return report('TERMINE', 'Correction annulee : le .gitignore n a pas ete touche.', { alreadyDone: true });
  }
  if (pend && pend.protected && PROTECT_CONFIRM_RE.test(prompt)) {
    PENDING.delete(sid);
    const r = ops.remove(pend.abs, pend.rel, { approve: true, confirmProtected: true,
      cls: pend.cls, home: input.home || pend.home, sessionId: sid, root: pend.root });
    rememberCkpt(sid, r.__dir, r.checkpoint);
    return report(r.status, r.text, { facts: r.facts, checkpoint: r.checkpoint, plan: r.plan,
      intention: 'delete' });
  }
  if (pend && pend.protected && CONFIRM_RE.test(prompt)) {
    return report('EN_ATTENTE',
      'Cible PROTEGEE : "' + pend.rel + '" ne se supprime pas sur un simple "oui". ' +
      'Ecrivez "je confirme la suppression de ' + pend.rel + '" pour l autoriser, ou "non" pour annuler.',
      { needsApproval: true, protected: true, plan: pend.plan, intention: 'delete' });
  }
  if (pend && CONFIRM_RE.test(prompt)) {
    PENDING.delete(sid);
    const r = ops.remove(pend.abs, pend.rel, { approve: true, confirmProtected: true,
      cls: pend.cls, home: input.home || pend.home, sessionId: sid });
    // Le dossier du point de retour vient d'ops.remove : "annule le run" le restaure.
    rememberCkpt(sid, r.__dir, r.checkpoint);
    const rest = PENDING_REST.get(sid) || [];
    PENDING_REST.delete(sid);
    if (rest.length) {
      return report('PARTIEL', r.text + ' RESTE A TRAITER (le modele s en occupe) : ' + rest.join(' ; '),
        { facts: r.facts, checkpoint: r.checkpoint, plan: r.plan, remaining: rest, intention: 'delete' });
    }
    return report(r.status, r.text, { facts: r.facts, checkpoint: r.checkpoint, plan: r.plan,
      intention: 'delete' });
  }
  if (pend && CANCEL_RE.test(prompt)) {
    PENDING.delete(sid);
    return report('TERMINE', 'Suppression annulee : rien n\'a ete touche sur le disque.', { alreadyDone: true });
  }

  const parsed = intentMod.parse(input.prompt);
  if (parsed.kind === 'complex') return { handled: false, why: parsed.why, modelCalls: 0 };

  // Composee : on execute les sous-taches DANS L'ORDRE, et on s'arrete au
  // premier echec (on ne continue pas sur un etat inconnu).
  const steps = parsed.kind === 'composed' ? parsed.parts : [parsed];
  const results = [];
  for (const step of steps) {
    if (step.kind !== 'file-op') {
      return { handled: false, why: 'sous-tache complexe : ' + (step.why || '?'), modelCalls: 0, partial: results };
    }
    const r = handleOne(step, input, t);
    if (!r.handled) return { handled: false, why: r.why, modelCalls: 0, partial: results };
    results.push(r);
    // En attente d'approbation : on memorise ce qui RESTE a faire, sinon la
    // suite de la consigne composee serait perdue au tour suivant.
    if (r.status === 'EN_ATTENTE' && parsed.kind === 'composed') {
      PENDING_REST.set(sid, steps.slice(results.length).map((x) => x.text || x.why || x.op).filter(Boolean));
    }
    if (r.status === 'ECHEC' || r.status === 'EN_ATTENTE') {
      return Object.assign({}, r, { steps: results, timing: t.finish(), modelCalls: 0 });
    }
  }
  if (results.length === 1) return Object.assign({}, results[0], { timing: t.finish(), modelCalls: 0 });
  const text = results.map((r) => r.text).join('\n');
  const facts = results.reduce((a, r) => {
    const f = (r && r.facts) || {};
    a.deleted = a.deleted.concat(f.deleted || []);
    a.created = a.created.concat(f.created || []);
    a.modified = a.modified.concat(f.modified || []);
    return a;
  }, { deleted: [], created: [], modified: [] });
  return report('TERMINE', text, { steps: results, facts, timing: t.finish(), composed: true });
}

function handleOne(step, input, t) {
  const root = path.resolve(input.root || process.cwd());
  const home = input.home || root;
  const sessionId = input.sessionId || 'session';
  const op = step.op;

  // ---- list sans cible : le projet entier
  if (op === 'list' && !step.target) {
    return doList(root, '', root);
  }
  // Creation : la cible n'existe pas encore, c'est normal. On construit le
  // chemin dans le projet, en refusant tout ce qui sort ou qui touche une
  // zone protegee.
  if (op === 'create_file' || op === 'create_dir') {
    // "cree X avec ce contenu" : le contenu est dans le contexte du modele,
    // pas dans la consigne. On ne devine pas : le tour normal s'en charge.
    // E1-2 : un contenu ABSENT n'est jamais invente par le moteur. Le chemin
    // rapide rendait "Quel contenu ?" et court-circuitait le tour : plus
    // d'ecriture proposee, donc plus d'approbation P52 et un tour qui ne
    // pouvait ni aboutir ni etre approuve. La consigne "cree X" sans contenu
    // repart donc vers le modele, qui propose le contenu ; l'ecriture passe
    // ensuite par l'approbation habituelle (diff), et le moteur reste seul
    // juge de la verification sur disque.
    if (op === 'create_file' && step.content == null) {
      // E1-2 : avec un moteur interactif (modele dispo), la creation sans
      // contenu repart vers le modele : il propose le contenu, l ecriture
      // passe par l approbation P52, et la suppression/creation reste verifiee
      // sur disque. Sans moteur (poste hors ligne, banc pur), le moteur
      // repond la question deterministe : "Quel contenu ?".
      if (input.engineApproval || input.hasModel) {
        return { handled: false, why: 'contenu absent : le modele doit le proposer (approbation P52)', modelCalls: 0 };
      }
      return report('EN_ATTENTE', 'Quel contenu mettre dans "' + paths.normalizeTarget(step.target || '') + '" ? ' +
        'Donnez-le texte (je n invente pas le contenu), ou utilisez un bloc de code.', { needsContent: true });
    }
    const rel0 = paths.normalizeTarget(step.target || '');
    if (!rel0) return report('EN_ATTENTE', 'Quel fichier creer ? Donnez un chemin dans le projet.', { needsTarget: true });
    const abs0 = path.isAbsolute(rel0) ? rel0 : path.join(root, rel0);
    const cls0 = paths.classify(abs0, root);
    if (cls0 === 'outside') return report('ECHEC', 'Refus : "' + rel0 + '" est hors du projet.');
    if (cls0 === 'protected') return report('ECHEC', 'Refus : "' + rel0 + '" est dans une zone protegee.');
    return op === 'create_file'
      ? doCreateFile(root, rel0, abs0, step.content)
      : doCreateDir(root, rel0, abs0);
  }
  const res = paths.resolve(root, step.target || '');
  t.mark('resolve');
  if (!res.ok) {
    if (res.reason === 'ambiguous') return choiceReport(res, op);
    // Cible absente : la resolution guidee (liste, "cible abandonnee", arret
    // apres 2 echecs) appartient au moteur. On lui rend la main au lieu de
    // court-circuiter ses protections.
    // P73-B7 : la reponse "cible absente" n'est rendue par le chemin rapide que
    // si la demande est VRAIMENT une demande de fichier : consigne courte, ou
    // operation destructive (supprimer/deplacer/renommer/copier), la ou une
    // chute silencieuse vers le modele a coute 148 s et 4 appels (defaut D2).
    // Une consigne longue et bavarde qui mentionne un outil garde le modele.
    const mots70 = String(input && input.prompt || '').trim().split(/\s+/).filter(Boolean).length;
    // Perimetre P73 : la SUPPRESSION (le cas ou la chute silencieuse vers le
    // modele a coute 148 s et 4 appels). Les autres operations gardent le
    // comportement historique : la resolution guidee appartient au moteur.
    const destructif70 = String(step.op) === 'delete';
    const parle70 = destructif70 || mots70 <= 8 && destructif70;
    if (res.reason === 'absent' && !parle70) {
      return { handled: false, why: 'cible absente sur une consigne longue : le modele decide', modelCalls: 0 };
    }
    if (res.reason === 'no_target' && !parle70) {
      return { handled: false, why: 'cible non precisee sur une consigne longue : le modele decide', modelCalls: 0 };
    }
    if (res.reason === 'absent') {
      // P73-B7 : une intention CLAIRE (verbe + cible) dont la cible n'existe
      // pas ne part PAS silencieusement au modele (defaut D2 : 148 s, 4 appels,
      // ECHEC). Le chemin rapide le DIT, avec les noms proches, et ne touche a
      // rien. La liste guidee du moteur reste possible : dites "liste".
      const proches = (res.suggestions || []).slice(0, 5);
      const cible = String(res.target || step.target || '');
      const liste = proches.length ? (' Plus proches : ' + proches.join(', ') + '.') : '';
      return report('ECHEC',
        'La cible "' + cible + '" n existe pas sur le disque (verifie).' + liste +
        ' Rien n a ete modifie. Donnez le chemin exact, ou dites "liste" pour voir les fichiers.',
        { facts: { deleted: [], created: [], modified: [] }, notFound: true, candidates: proches });
    }
    if (res.reason === 'no_target') {
      return report('EN_ATTENTE', 'Quelle cible ? Donnez un chemin dans le projet. Rien n a ete modifie.',
        { needsTarget: true });
    }
    if (res.reason === 'no_target') {
      return report('EN_ATTENTE', 'Sur quoi ? Donnez un chemin dans le projet (je ne devine pas la cible).', { needsTarget: true });
    }
    // P72-D19 : aucune raison technique brute a l ecran ("outside", "absent").
    const phrases = {
      outside: 'Refus : cette cible est hors du projet.',
      protected: 'Refus : cette cible est protegee (confirmation explicite exigee).',
      no_target: 'Sur quoi ? Donnez un chemin dans le projet.',
    };
    const phrase = phrases[res.reason] || 'Refus : cette cible ne peut pas etre utilisee.';
    return report('ECHEC', phrase + (res.target ? ' Cible : "' + res.target + '".' : ''));
  }
  if (op === 'read') return doRead(root, res.rel, res.abs);
  if (op === 'list') return doList(root, res.rel, res.abs);

  if (op === 'delete') {
    const r = ops.remove(res.abs, res.rel, {
      approve: !!input.approve,
      confirmProtected: !!input.confirmProtected,
      cls: res.cls, home, sessionId, root,
    });
    if (r.code === 'checkpoint_failed' || r.code === 'outside') {
      return report(r.status || 'ECHEC', r.text);
    }
    if ((r.code === 'needs_approval' || r.code === 'needs_protected_confirmation') && input.engineApproval) {
      // L'operateur peut repondre (interface) : on lui pose la question par le
      // mecanisme d'approbation du moteur, pas par un second systeme. Aucun
      // appel modele, et l'operation n'est PAS executee ici.
      // E1-1 : on memorise AUSSI l attente quand l interface peut repondre : la
      // confirmation distincte d une cible protegee se fait par une PHRASE
      // explicite au tour suivant, pas par un bouton "Approuver".
      PENDING.set(sessionId, { abs: res.abs, rel: res.rel, plan: r.plan, cls: res.cls,
        home: home, ts: Date.now(), root: root, protected: r.code === 'needs_protected_confirmation' });
      return { handled: true, needsEngineApproval: true, status: 'EN_ATTENTE', modelCalls: 0, intention: 'delete',
        text: verified.resultLine('EN_ATTENTE', r.approval),
        request: { id: 'p70-' + sessionId + '-' + Date.now(), tool: 'delete',
          summary: r.approval, pattern: { text: res.rel } },
        hold: { abs: res.abs, rel: res.rel, cls: res.cls, home: home, sessionId: sessionId,
          root: root, plan: r.plan, protected: r.code === 'needs_protected_confirmation' },
        plan: r.plan, protected: r.code === 'needs_protected_confirmation' };
    }
    if (r.code === 'needs_approval' || r.code === 'needs_protected_confirmation') {
      PENDING.set(sessionId, { abs: res.abs, rel: res.rel, plan: r.plan, cls: res.cls,
        home: home, ts: Date.now(), root: root, protected: r.code === 'needs_protected_confirmation' });
      return report('EN_ATTENTE', r.approval + ' Repondez "oui" pour confirmer, "non" pour annuler.',
        { needsApproval: true, plan: r.plan, code: r.code,
          protected: r.code === 'needs_protected_confirmation' });
    }
    if (r.code === 'absent') return absentReport({ target: res.rel, suggestions: [] }, op);
    // P72-T3 : le point de retour d'une suppression DIRECTE etait perdu (seul
    // le chemin "approbation puis oui" le memorisait) : "annule le run" ne
    // pouvait donc rien restaurer. On le memorise ici aussi.
    rememberCkpt(sessionId, r.__dir, r.checkpoint);
    return report(r.status, r.text, { facts: r.facts, checkpoint: r.checkpoint, plan: r.plan });
  }

  if (op === 'create_file') return doCreateFile(root, res.rel, res.abs, step.content);
  if (op === 'create_dir') return doCreateDir(root, res.rel, res.abs);

  if (op === 'rename' || op === 'move' || op === 'copy') {
    if (!step.to) return report('EN_ATTENTE', 'Nouveau nom ? (exemple : "renomme ' + res.rel + ' en notes.txt")', { needsTarget: true });
    const to = paths.resolve(root, step.to);
    const toAbs = to.ok ? to.abs : path.join(root, paths.normalizeTarget(step.to));
    const toRel = to.ok ? to.rel : paths.normalizeTarget(step.to);
    return doRename(root, res.abs, res.rel, toAbs, toRel, op === 'copy');
  }
  return { handled: false, why: 'operation non prise en charge par le chemin rapide : ' + op, modelCalls: 0 };
}

/** Execute une operation mise en attente, APRES accord de l'operateur. */
function executeApproved(hold, input) {
  input = input || {};
  hold = hold || {};
  const t = timing.start();
  const sid = hold.sessionId || input.sessionId || 'session';
  try {
    // E1-1 : une cible protegee ne part pas sur l approbation ordinaire.
    if (hold.protected && hold.confirmProtected !== true) {
      PENDING.set(sid, { abs: hold.abs, rel: hold.rel, cls: hold.cls, home: hold.home,
        sessionId: sid, protected: true, root: hold.root });
      const out = report('EN_ATTENTE',
        'Cible PROTEGEE : "' + hold.rel + '" exige une confirmation distincte de l approbation. ' +
        'Ecrivez "je confirme la suppression de ' + hold.rel + '" pour l autoriser, ou "non".',
        { needsApproval: true, protected: true });
      out.timing = t.finish();
      return out;
    }
    PENDING.delete(sid);
    if (hold.kind === 'gitignore') {
      const out = doGitignoreFix({ root: hold.root || hold.abs, sessionId: sid, approve: true });
      out.timing = t.finish();
      return out;
    }
    const r = ops.remove(hold.abs, hold.rel, { approve: true, confirmProtected: true,
      cls: hold.cls, home: hold.home || hold.abs, sessionId: sid, root: hold.root });
    rememberCkpt(sid, r.__dir, r.checkpoint);
    const rest = PENDING_REST.get(sid) || [];
    PENDING_REST.delete(sid);
    const text = rest.length
      ? r.text + ' RESTE A TRAITER (le modele s en occupe) : ' + rest.join(' ; ')
      : r.text;
    const out = report(rest.length ? 'PARTIEL' : r.status, text,
      { facts: r.facts, checkpoint: r.checkpoint, plan: r.plan, remaining: rest });
    out.timing = t.finish();
    return out;
  } catch (e) {
    const out = report('ECHEC', 'Suppression impossible : ' + String((e && e.message) || e).slice(0, 160));
    out.timing = t.finish();
    return out;
  }
}

// P72 : les demandes que le chemin rapide traite SANS modele, en une seule
// question. Le serveur s'en sert pour ne pas faire patienter 180 s un runtime
// absent avant une operation qui n'a pas besoin de lui.
function isLocalOnly(prompt) {
  const p = String(prompt || '');
  if (!p.trim()) return false;
  if (UNDO_RE.test(p)) return true;
  // E1-3 : une question qui ne s adresse qu au LOGICIEL (analyse, doctor,
  // environnement, journaux, licence, extensions, runtime, gestion centralisee,
  // audit) ne doit pas attendre un runtime absent avant d etre servie. Sans
  // cela, la recette releve jusqu a 180 s d attente pour des tours a 0 appel
  // modele (defaut trouve par scripts/e1/e1-recette.js).
  try {
    const pr = require('./platform-route');
    if (pr.parse(p)) return true;
  } catch (_) { /* route indisponible : on ne decide rien */ }
  try {
    const reg = require('./../capabilityRegistry');
    if (reg.matchTargetless(p)) return true;
  } catch (_) { /* idem */ }
  // E1-3 : un calcul deterministe ne depend pas du modele non plus.
  try {
    const calc = require('./../calc');
    if (calc.isCalc(p)) return true;
  } catch (_) { /* idem */ }
  try {
    const it = require('./intent').parse(p);
    if (it && (it.kind === 'file-op' || it.kind === 'composed')) return true;
  } catch (_) { /* on ne decide rien sur une erreur */ }
  return false;
}

module.exports = {
  isGitignoreFix,
  isLocalOnly, tryHandle, handleOne, executeApproved, PENDING, LAST_CKPT };
