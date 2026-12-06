'use strict';
/**
 * E1-2 : CHANGEMENTS DE FICHIERS -> explorateur de l'editeur.
 *
 * Le panneau de l'agent recueille les changements du tour (cree / modifie /
 * supprime / renomme) et doit :
 *   - rafraichir l'explorateur de fichiers APRES CHAQUE changement ;
 *   - reveler le fichier concerne quand c'est pertinent (il existe encore).
 *
 * Ce module ne contient AUCUNE dependance a vscode : il recoit l'objet
 * `vscode` en parametre. C'est ce qui permet de le prouver hors editeur avec
 * un faux `vscode` qui note les commandes executees (voir
 * scripts/e1/e1-panel.js).
 *
 * ASCII only.
 */

const KINDS = {
  created: { label: 'cree', icon: 'add', reveal: true },
  created_dir: { label: 'dossier cree', icon: 'new-folder', reveal: true },
  modified: { label: 'modifie', icon: 'edit', reveal: true },
  deleted: { label: 'supprime', icon: 'trash', reveal: false },
  renamed: { label: 'renomme', icon: 'diff-renamed', reveal: true },
};

function label(kind) {
  return (KINDS[kind] && KINDS[kind].label) || String(kind || '?');
}

function icon(kind) {
  return (KINDS[kind] && KINDS[kind].icon) || 'circle-filled';
}

/** Chemin relatif sur (jamais hors projet, jamais absolu). */
function safeRel(root, rel) {
  const p = String(rel || '');
  if (!p || p.indexOf('\0') !== -1) return null;
  if (/^([a-zA-Z]:[\\/]|[\\/])/.test(p)) return null;
  if (p.split(/[\\/]/).indexOf('..') !== -1) return null;
  return p;
}

function joinRel(root, rel) {
  const sep = (root && root.indexOf('\\') !== -1) ? '\\' : '/';
  const clean = String(root || '').replace(/[\\/]+$/, '');
  return clean + sep + String(rel || '').replace(/^[\\/]+/, '').replace(/\//g, sep);
}

/**
 * Applique un changement a l'editeur.
 * @param {{vscode:object, root:string, change:object}} o
 * @returns {{refreshed:boolean, revealed:string|null, commands:string[], error?:string}}
 */
function applyChange(o) {
  const vscode = (o && o.vscode) || null;
  const root = (o && o.root) || '';
  const change = (o && o.change) || {};
  const out = { refreshed: false, revealed: null, commands: [] };
  if (!vscode || !vscode.commands || typeof vscode.commands.executeCommand !== 'function') {
    out.error = 'vscode indisponible';
    return out;
  }
  const run = (cmd, arg) => {
    try {
      if (arg === undefined) vscode.commands.executeCommand(cmd);
      else vscode.commands.executeCommand(cmd, arg);
      out.commands.push(cmd);
      return true;
    } catch (_) { return false; }
  };
  // 1. rafraichir l'explorateur APRES CHAQUE changement.
  out.refreshed = run('workbench.files.action.refreshFilesExplorer');
  // 2. reveler le fichier concerne quand il existe encore.
  const k = String(change.kind || '');
  const reveal = (KINDS[k] && KINDS[k].reveal) !== false;
  const rel = safeRel(root, change.path || change.to);
  if (reveal && rel && vscode.Uri && typeof vscode.Uri.file === 'function') {
    try {
      const abs = joinRel(root, rel);
      const uri = vscode.Uri.file(abs);
      if (run('revealInExplorer', uri)) out.revealed = rel;
    } catch (_) { /* reveler n'est jamais bloquant */ }
  }
  return out;
}

module.exports = { KINDS, label, icon, safeRel, joinRel, applyChange };
