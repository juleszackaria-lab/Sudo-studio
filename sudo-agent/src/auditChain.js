/**
 * SUDO STUDIO - E4-9 : export lisible et VERIFIABLE du journal d'audit.
 *
 * Le journal (format P21) ecrit deux fichiers dans le meme dossier :
 *   agent.log   : lignes lisibles   "TS [NIVEAU] [composant] [corr] message | k=v ..."
 *   agent.jsonl : les memes entrees en JSON (v, ts, level, component, corr, msg, fields)
 *
 * Ce module en tire un export d'audit :
 *   - une ligne par entree : QUI (session/operateur), QUOI (outil/cible),
 *     QUAND (horodatage), le DIFF (nombre de lignes + empreinte), le VERDICT ;
 *   - chaque ligne porte `prev` (empreinte de la ligne precedente) et
 *     `hash` (SHA-256 de prev + corps de la ligne) : la chaine se rompt si une
 *     ligne est MODIFIEE ou SUPPRIMEE ;
 *   - `verifier(fichier)` refait le calcul et dit exactement quelle ligne a
 *     bouge ; la commande est `node scripts/audit-export.js --verify <fichier>` ;
 *   - aucun secret : le filtre existant (journal.maskSecrets / maskSecretsDeep)
 *     passe sur chaque champ AVANT l'ecriture, puis un controle final refuse
 *     d'ecrire si un motif de secret subsiste.
 *
 * stdlib pure, ASCII only, aucun reseau.
 */
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const MARQUE = 'SUDO-AUDIT-CHAINE-V1';
const GENESE = 'GENESE';
const FORMAT_LIGNE = /^#(\d{6}) /;

function sha256(s) {
  return crypto.createHash('sha256').update(String(s), 'utf8').digest('hex');
}

/** Ordre stable des cles : deux exports des memes donnees sont identiques. */
function canonique(v) {
  if (v === null || v === undefined) return 'null';
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  if (typeof v === 'string') return JSON.stringify(v);
  if (Array.isArray(v)) return '[' + v.map(canonique).join(',') + ']';
  const cles = Object.keys(v).sort();
  return '{' + cles.map((k) => JSON.stringify(k) + ':' + canonique(v[k])).join(',') + '}';
}

function journalModule() {
  try { return require('./journal'); } catch (_) { return null; }
}
function masquer(v) {
  const j = journalModule();
  if (j && typeof j.maskSecretsDeep === 'function') return j.maskSecretsDeep(v, 0);
  return v;
}

// ---------------------------------------------------------------------------
// Lecture des sources
// ---------------------------------------------------------------------------
function dossierJournal(opts) {
  const o = opts || {};
  if (o.dossier) return String(o.dossier);
  const j = journalModule();
  if (j && typeof j.resolveLogsDir === 'function') {
    try { return j.resolveLogsDir({ home: o.home }); } catch (_) { /* repli */ }
  }
  return path.join(String(o.home || process.cwd()), 'logs');
}

function lignesTexte(fichier) {
  try { return fs.readFileSync(fichier, 'utf8').split(/\r?\n/).filter((l) => l.trim() !== ''); }
  catch (_) { return null; }
}

/** Parse une ligne humaine P21 : "TS [LVL] [comp] [corr] msg | k=v k2=v2". */
function parserHumain(ligne) {
  const m = /^(\S+)\s+\[([A-Z]+)\s*\]\s+\[([^\]]*)\]\s+\[([^\]]*)\]\s+(.*)$/.exec(ligne);
  if (!m) return null;
  const reste = m[5];
  const i = reste.indexOf(' | ');
  const msg = i === -1 ? reste : reste.slice(0, i);
  const fields = {};
  if (i !== -1) {
    for (const morceau of reste.slice(i + 3).split(/\s+(?=[A-Za-z0-9_.-]+=)/)) {
      const j = morceau.indexOf('=');
      if (j <= 0) continue;
      fields[morceau.slice(0, j)] = morceau.slice(j + 1);
    }
  }
  return { ts: m[1], level: m[2].trim().toLowerCase(), component: m[3], corr: m[4],
    msg: msg, fields: fields };
}

/**
 * Entrees du journal, dans l'ordre du temps.
 * -> { source, entrees: [...], fichiers: [...] }
 */
function lireEntrees(opts) {
  const o = opts || {};
  const dir = dossierJournal(o);
  const jsonl = path.join(dir, 'agent.jsonl');
  const humain = path.join(dir, 'agent.log');
  const entrees = [];
  const fichiers = [];
  const lignesJson = lignesTexte(jsonl);
  if (lignesJson) {
    fichiers.push(jsonl);
    for (const l of lignesJson) {
      try { entrees.push(JSON.parse(l)); } catch (_) { /* ligne illisible : ignoree */ }
    }
    return { source: 'agent.jsonl', entrees: entrees, fichiers: fichiers };
  }
  const lignesHum = lignesTexte(humain);
  if (lignesHum) {
    fichiers.push(humain);
    for (const l of lignesHum) {
      const e = parserHumain(l);
      if (e) entrees.push(e);
    }
    return { source: 'agent.log', entrees: entrees, fichiers: fichiers };
  }
  return { source: 'aucune', entrees: [], fichiers: [] };
}

// ---------------------------------------------------------------------------
// Mise en forme d'une entree
// ---------------------------------------------------------------------------
function valeurTexte(v) {
  if (v === undefined || v === null) return '';
  if (typeof v === 'object') return JSON.stringify(masquer(v));
  return String(v);
}

/**
 * Une entree de journal -> un evenement d'audit lisible :
 * qui, quoi, quand, diff, verdict. Tout ce qui n'est pas lisible est tu,
 * jamais invente.
 */
function evenement(e) {
  const f = (e && e.fields) || {};
  // Le filtre de secrets existant passe AVANT toute mise en forme.
  const msg = String(masquer(String((e && e.msg) || '')));
  const qui = valeurTexte(f.session || f.operateur || f.user || 'moteur');
  const quoi = valeurTexte(f.tool || f.request || f.intention || f.name || e.component || '?');
  const cible = valeurTexte(f.target || f.path || f.cible || f.command || '');
  // Le VERDICT d'abord (champ explicite), sinon la decision d'approbation.
  const verdict = valeurTexte(f.verdict || f.decision || f.effDecision || f.code || f.statut || '');
  let diff = '';
  if (f.diff !== undefined) {
    const d = (typeof f.diff === 'string') ? f.diff : valeurTexte(f.diff);
    diff = d.split('\n').length + ' ligne(s) sha256=' + sha256(d).slice(0, 16);
  } else if (f.diffLignes !== undefined) {
    diff = valeurTexte(f.diffLignes) + ' ligne(s)';
  }
  return {
    quand: String((e && e.ts) || ''),
    niveau: String((e && e.level) || 'info'),
    composant: String(masquer(String((e && e.component) || ''))),
    corr: String((e && e.corr) || ''),
    message: msg,
    qui: qui, quoi: quoi, cible: cible, verdict: verdict, diff: diff,
  };
}

function corpsLigne(n, ev) {
  const morceaux = [
    '#' + String(n).padStart(6, '0'),
    ev.quand,
    '[' + ev.niveau.toUpperCase() + ']',
    ev.composant,
    'qui=' + (ev.qui || '-'),
    'quoi=' + (ev.quoi || '-'),
  ];
  if (ev.cible) morceaux.push('cible=' + ev.cible);
  if (ev.verdict) morceaux.push('verdict=' + ev.verdict);
  if (ev.diff) morceaux.push('diff=' + ev.diff);
  morceaux.push('msg=' + JSON.stringify(ev.message));
  return morceaux.join(' ');
}

/** Ligne complete = corps + prev + hash (le hash couvre prev + corps). */
function ligneChaine(n, ev, prev) {
  const corps = corpsLigne(n, ev);
  return corps + ' prev=' + prev + ' hash=' + sha256(prev + '\n' + corps);
}

// ---------------------------------------------------------------------------
// Export
// ---------------------------------------------------------------------------
/**
 * Construit l'export en memoire (aucune ecriture).
 * -> { ok, texte, lignes, entrees, source, fichiers, tete, queue, secretRefuse }
 */
function exporter(opts) {
  const lu = lireEntrees(opts);
  const evs = lu.entrees.map(evenement);
  const lignes = [];
  let prev = GENESE;
  const tete = [
    '# Journal d audit Sudo Studio - ' + MARQUE,
    '# source : ' + lu.source + ' (' + evs.length + ' entree(s) retenue(s))',
    '# chaque ligne : #numero quand [niveau] composant qui= quoi= ... prev=<empreinte> hash=<sha256(prev + corps)>',
    '# verification : node scripts/audit-export.js --verify <ce fichier>',
    '#',
  ];
  for (let i = 0; i < evs.length; i++) {
    const ligne = ligneChaine(i + 1, evs[i], prev);
    const m = /prev=([0-9a-f]{64}|GENESE) hash=([0-9a-f]{64})$/.exec(ligne);
    prev = m[2];
    lignes.push(ligne);
  }
  const texte = tete.concat(lignes).join('\n') + '\n';
  // Dernier filet : aucun motif de secret ne doit subsister dans l export.
  const j = journalModule();
  const secretRefuse = !!(j && typeof j.maskSecrets === 'function' && j.maskSecrets(texte) !== texte);
  return { ok: true, texte: texte, lignes: lignes, entrees: evs.length, source: lu.source,
    fichiers: lu.fichiers, tete: GENESE, queue: prev, secretRefuse: secretRefuse };
}

/** Ecrit l'export (tmp + rename) ; refuse d'ecrire si un secret subsiste. */
function ecrireExport(opts) {
  const o = opts || {};
  const r = exporter(o);
  if (r.secretRefuse) {
    return { ok: false, code: 'secret_detecte',
      error: 'export refuse : un secret subsiste apres le filtre (aucun fichier ecrit).' };
  }
  if (!o.sortie) return { ok: false, code: 'no_output', error: 'aucune sortie demandee.' };
  const f = String(o.sortie);
  try {
    fs.mkdirSync(path.dirname(f), { recursive: true });
    const tmp = f + '.tmp-' + process.pid;
    fs.writeFileSync(tmp, r.texte, 'utf8');
    fs.renameSync(tmp, f);
  } catch (e) {
    return { ok: false, code: 'write_failed', error: 'ecriture impossible : ' + String((e && e.message) || e) };
  }
  return { ok: true, fichier: f, entrees: r.entrees, source: r.source, queue: r.queue,
    lignes: r.lignes.length };
}

// ---------------------------------------------------------------------------
// Verification
// ---------------------------------------------------------------------------
/**
 * Verifie un export : refait la chaine ligne par ligne.
 * -> { ok, entrees, modifiees: [n], supprimees: [n], raison }
 * Une ligne modifiee -> hash faux. Une ligne supprimee -> numero manquant ou
 * prev qui ne correspond plus a la ligne precedente.
 */
function verifier(fichier) {
  const lignes = lignesTexte(String(fichier || ''));
  if (lignes === null) return { ok: false, code: 'unreadable', entrees: 0,
    modifiees: [], supprimees: [], raison: 'fichier illisible : ' + String(fichier) };
  const corps = lignes.filter((l) => !l.startsWith('#') || FORMAT_LIGNE.test(l));
  const retenues = corps.filter((l) => FORMAT_LIGNE.test(l));
  if (!retenues.length) return { ok: false, code: 'empty', entrees: 0,
    modifiees: [], supprimees: [], raison: 'aucune ligne d audit (#' + '000001) dans le fichier.' };
  const modifiees = [];
  const supprimees = [];
  let prev = GENESE;
  let attendu = 1;
  for (const ligne of retenues) {
    const m = FORMAT_LIGNE.exec(ligne);
    const n = parseInt(m[1], 10);
    const mp = / prev=([0-9a-f]{64}|GENESE) hash=([0-9a-f]{64})$/.exec(ligne);
    if (!mp) { modifiees.push(n); continue; }
    if (n !== attendu) {
      for (let k = attendu; k < n; k++) supprimees.push(k);
      attendu = n;
    }
    attendu = n + 1;
    const posPrev = ligne.lastIndexOf(' prev=');
    const corpsSansHash = posPrev === -1 ? ligne : ligne.slice(0, posPrev);
    const attenduHash = sha256(mp[1] + '\n' + corpsSansHash);
    if (mp[1] !== prev || attenduHash !== mp[2]) {
      if (mp[1] !== prev) supprimees.push(n);   // chaine rompue : une entree manque
      else modifiees.push(n);                   // contenu change
    }
    prev = mp[2];
  }
  const ok = modifiees.length === 0 && supprimees.length === 0;
  return {
    ok: ok, code: ok ? 'ok' : 'rompue', entrees: retenues.length,
    modifiees: modifiees, supprimees: supprimees,
    queue: prev,
    raison: ok ? 'chaine intacte (' + retenues.length + ' entree(s))'
      : ('chaine rompue : ' + (modifiees.length ? 'ligne(s) modifiee(s) ' + modifiees.join(',') + ' ' : '')
        + (supprimees.length ? 'ligne(s) supprimee(s) ou manquante(s) ' + supprimees.join(',') : '')).trim(),
  };
}

module.exports = {
  MARQUE, GENESE, sha256, canonique, parserHumain, lireEntrees, evenement,
  corpsLigne, ligneChaine, exporter, ecrireExport, verifier, dossierJournal,
};
