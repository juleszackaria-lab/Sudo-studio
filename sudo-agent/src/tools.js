// Sudo Agent tools (P25-a). read, list, glob, grep, write, edit, patch,
// bash, delete, rename, append, mkdir (+ registry-only todo/reply/done).
// Every file path is boundary-contained (boundary.js), every shell command
// goes through the P8 sandbox module when present (L1 restricted mode +
// verdicts) plus the P25 default deny list, mutating tools ask unless a
// session/project rule matches, and write is CREATE-ONLY (existing files
// go through edit/append). Stdlib only. ASCII only.
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, execFile } = require('child_process');
const { resolveInRoot } = require('./boundary');
const perm = require('./permissions');
const ckpt = require('./checkpoints');
const mcpSafety = require('./mcpSafety'); // E4-8 : annulable / non annulable
const { maskSecrets } = require('./journal');
const { PLAN_REFUSED } = require('./modes');
const pmap = require('./projectmap');
const prereq = require('./prereq');
const skillsMod = require('./skills');
const extMod = require('./extensions');
const msgs = require('./msgs');
const stepcheck = require('./stepcheck'); // P65-D11: garde de syntaxe avant validation
const profiles = require('./profiles');
const verifyMod = require('./verify');
const mcpMod = require('./mcp');
const execMod = require('./exec');
const genMod = require('./gen');
const bizMod = require('./biz');
const platformMod = require('./platform');
const quotas = require('./quotas'); // E4-5 : quotas de session (fichier de donnees)
const projectOps = require('./projectOps'); // E4-6 : capacites deterministes du projet
const symbolIndex = require('./symbolIndex'); // E4-7 : index de symboles + renommage
const PROC_QUOTA_LIBERES = new Set(); // E4-5 : processus deja rendus au quota // P59-A: platform bridge (audit, analyse, devops, doctor, logs...)

const MAX_READ_BYTES = 1024 * 1024;
const MAX_READ_LINES = 2000;
const MAX_LIST = 200;
const MAX_GLOB = 200;
const MAX_GREP = 100;
const MAX_GREP_FILE = 256 * 1024;
const MAX_DIFF_LINES = 200;
const MAX_BASH_BYTES = 64 * 1024;
const BASH_DEFAULT_TIMEOUT = 30000;
const BASH_MAX_TIMEOUT = 120000;
// P53-2: control commands (build/test/analyze/install) get 120 s by default
// -- configurable, clamped to the tool max. A plain command keeps 30 s.
const CONTROL_DEFAULT_TIMEOUT = 120000;
const CONTROL_RE = /(^|[\s;&|])(test|tests|analyze|build|compile|lint|check|typecheck|install|get|run build|run test|pub get|assemble|gradle)([\s;]|$)/i;
function isControlCommand(cmd) {
  const c = String(cmd || '');
  return CONTROL_RE.test(c) && /^\s*[\w./\\:-]*\s*(flutter|dart|npm|npx|yarn|pnpm|node|gradle|gradlew|mvn|dotnet|go|cargo|make|pytest|python|python3|pip|pip3|cmake|msbuild)\b/i.test(c);
}
function controlTimeout() {
  const v = parseInt(process.env.SUDO_AGENT_CONTROL_TIMEOUT_MS, 10);
  if (Number.isFinite(v) && v >= 5000) return Math.min(BASH_MAX_TIMEOUT, v);
  return Math.min(BASH_MAX_TIMEOUT, CONTROL_DEFAULT_TIMEOUT);
}

// ---------------------------------------------------------------------------
// P8 sandbox module (real one, monorepo). Absent in a bare package -> the
// internal boundary + deny list still apply (fail restricted, journaled).
// ---------------------------------------------------------------------------
let _p8 = null;
let _p8Tried = false;
function p8() {
  if (!_p8Tried) {
    _p8Tried = true;
    try { _p8 = require('../../sudo-ai-extension/src/agent/sandbox.js'); }
    catch (_) { _p8 = null; }
  }
  return _p8;
}
function p8Available() { return !!p8(); }

// Spawn seam: production uses child_process.spawn; tests inject a fake to
// capture hidden-window opts. Never changes production behavior by itself.
let _spawnFn = null;
function setSpawnFn(fn) { _spawnFn = typeof fn === 'function' ? fn : null; }
function spawner() { return _spawnFn || spawn; }

let _l2 = null; // cached per process: { via, reason }
function l2status() {
  if (_l2) return _l2;
  const mod = p8();
  if (!mod) { _l2 = { via: null, reason: 'module P8 absent' }; return _l2; }
  try { _l2 = mod.pickL2(mod.detectL2()); }
  catch (_) { _l2 = { via: null, reason: 'detection impossible' }; }
  return _l2;
}

function filterEnvFallback(input) {
  const out = {};
  const src = input || {};
  for (const k of Object.keys(src)) {
    if (k === 'SUDO_AGENT_TOKEN') continue;
    if (/secret|token|password|passwd|private[_-]?key|api[_-]?key|authorization|credential/i.test(k)) continue;
    out[k] = src[k];
  }
  return out;
}

// ---------------------------------------------------------------------------
// Display diff (prefix/suffix trim). For operator display, not for applying.
// ---------------------------------------------------------------------------
function diffLines(oldStr, newStr) {
  const a = String(oldStr === undefined || oldStr === null ? '' : oldStr).split('\n');
  const b = String(newStr === undefined || newStr === null ? '' : newStr).split('\n');
  let pre = 0;
  while (pre < a.length && pre < b.length && a[pre] === b[pre]) pre += 1;
  let suf = 0;
  while (suf < a.length - pre && suf < b.length - pre && a[a.length - 1 - suf] === b[b.length - 1 - suf]) suf += 1;
  const out = [];
  const ctx = 3;
  for (let i = Math.max(0, pre - ctx); i < pre; i++) out.push('  ' + a[i]);
  for (let i = pre; i < a.length - suf; i++) out.push('- ' + a[i]);
  for (let i = pre; i < b.length - suf; i++) out.push('+ ' + b[i]);
  for (let i = b.length - suf; i < Math.min(b.length, b.length - suf + ctx); i++) out.push('  ' + b[i]);
  if (out.length > MAX_DIFF_LINES) {
    return out.slice(0, MAX_DIFF_LINES).join('\n') + '\n... [diff tronque, ' + out.length + ' lignes]';
  }
  return out.join('\n');
}

// ---------------------------------------------------------------------------
// Strict unified-diff applier (no fuzz). Supports multi-file, creation
// (--- /dev/null) and deletion (+++ /dev/null).
// Returns { ok, files:[{ path, action }] } or { ok:false, error }.
// ---------------------------------------------------------------------------
function parsePatch(text) {
  const lines = String(text || '').split('\n');
  const files = [];
  let i = 0;
  const fail = (msg) => ({ ok: false, error: msg });
  while (i < lines.length) {
    const line = lines[i];
    if (!line.startsWith('--- ')) { i += 1; continue; } // skip preamble/garbage
    const oldPath = line.slice(4).trim().split('\t')[0];
    i += 1;
    if (i >= lines.length || !lines[i].startsWith('+++ ')) return fail('patch invalide: +++ manquant.');
    const newPath = lines[i].slice(4).trim().split('\t')[0];
    i += 1;
    const hunks = [];
    while (i < lines.length && lines[i].startsWith('@@ ')) {
      const m = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(lines[i]);
      if (!m) return fail('patch invalide: en-tete de bloc corrompue.');
      const hunk = { oldStart: +m[1], oldCount: m[2] === undefined ? 1 : +m[2], newStart: +m[3], newCount: m[4] === undefined ? 1 : +m[4], ops: [] };
      i += 1;
      while (i < lines.length && lines[i].length && (lines[i][0] === ' ' || lines[i][0] === '-' || lines[i][0] === '+' || lines[i][0] === '\\')) {
        // Next file header ends the hunk body (else '--- a/...' would be eaten
        // as a removal line). Headers always use a/, b/ or /dev/null.
        if (/^--- (a\/|\/dev\/null)/.test(lines[i]) || /^\+\+\+ (b\/|\/dev\/null)/.test(lines[i])) break;
        if (lines[i][0] === '\\') { i += 1; continue; } // "\ No newline" marker
        hunk.ops.push({ t: lines[i][0], s: lines[i].slice(1) });
        i += 1;
      }
      hunks.push(hunk);
    }
    if (!hunks.length) return fail('patch invalide: aucun bloc pour ' + newPath + '.');
    files.push({ oldPath, newPath, hunks });
  }
  if (!files.length) return fail('patch vide ou illisible.');
  return { ok: true, files };
}

function stripAB(p) {
  if (p === '/dev/null') return null;
  return p.replace(/^[ab]\//, '');
}

function applyHunks(content, hunks) {
  const hasNL = content.endsWith('\n');
  const src = (hasNL ? content.slice(0, -1) : content).split('\n');
  if (src.length === 1 && src[0] === '') src.length = 0;
  const out = [];
  let pos = 0; // 0-based cursor in src
  for (let hi = 0; hi < hunks.length; hi++) {
    const h = hunks[hi];
    const at = h.oldStart === 0 ? 0 : h.oldStart - 1;
    if (at < pos) return { ok: false, error: 'blocs dans le desordre (bloc ' + (hi + 1) + ').' };
    while (pos < at) { out.push(src[pos]); pos += 1; }
    for (const op of h.ops) {
      if (op.t === ' ') {
        if (src[pos] !== op.s) return { ok: false, error: 'contexte different (bloc ' + (hi + 1) + ', ligne ' + (pos + 1) + ').' };
        out.push(src[pos]); pos += 1;
      } else if (op.t === '-') {
        if (src[pos] !== op.s) return { ok: false, error: 'ligne a retirer absente (bloc ' + (hi + 1) + ', ligne ' + (pos + 1) + ').' };
        pos += 1;
      } else {
        out.push(op.s);
      }
    }
  }
  while (pos < src.length) { out.push(src[pos]); pos += 1; }
  return { ok: true, text: out.join('\n') + (out.length ? '\n' : '') };
}

// ---------------------------------------------------------------------------
// Minimal glob (** / * / ?) over a bounded walk.
// ---------------------------------------------------------------------------
function globToRegExp(pattern) {
  let re = '^';
  const p = String(pattern || '');
  for (let i = 0; i < p.length; i++) {
    const c = p[i];
    if (c === '*') {
      if (p[i + 1] === '*') {
        if (p[i + 2] === '/') { re += '(?:.*/)?'; i += 2; }
        else { re += '.*'; i += 1; }
      } else { re += '[^/]*'; }
    } else if (c === '?') { re += '[^/]'; }
    else if ('.+^${}()|[]\\'.indexOf(c) !== -1) { re += '\\' + c; }
    else { re += c; }
  }
  return new RegExp(re + '$');
}

function walkRel(root, dirAbs, maxEntries) {
  const out = [];
  const stop = () => out.length >= maxEntries;
  const visit = (dir, rel) => {
    if (stop()) return;
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); }
    catch (_) { return; }
    entries.sort((a, b) => (a.name < b.name ? -1 : 1));
    for (const e of entries) {
      if (stop()) return;
      const r = rel ? rel + '/' + e.name : e.name;
      try {
        if (e.isSymbolicLink()) { out.push({ rel: r, type: 'link' }); }
        else if (e.isDirectory()) { out.push({ rel: r, type: 'dir' }); visit(path.join(dir, e.name), r); }
        else if (e.isFile()) {
          let size = -1;
          try { size = fs.statSync(path.join(dir, e.name)).size; } catch (_) {}
          out.push({ rel: r, type: 'file', size });
        }
      } catch (_) {}
    }
  };
  const base = dirAbs ? path.relative(root, dirAbs) : '';
  visit(dirAbs || root, base === '' ? '' : base.split(path.sep).join('/'));
  return { entries: out, truncated: out.length >= maxEntries };
}

// ---------------------------------------------------------------------------
// Tool handlers. Each: async (ctx, args, resolved) -> result envelope.
// result: { ok, data?, error?, code?, summary, markRead?:[rel], created?:[rel], diff? }.
// ---------------------------------------------------------------------------
function isText(buf) {
  const n = Math.min(buf.length, 8192);
  for (let i = 0; i < n; i++) if (buf[i] === 0) return false;
  return true;
}

// R4-2b : une cible qui est un DOSSIER ne repond jamais \"introuvable\" : elle
// dit \"c'est un dossier\" et donne son contenu utile (entrees, bornees).
function reponseDossier(tool, r) {
  let entries = [];
  try { entries = fs.readdirSync(r.abs, { withFileTypes: true }).slice(0, 200).map((e) => (e.isDirectory() ? e.name + '/' : e.name)); } catch (_) {}
  const rel = r.rel || '.';
  return { entries, rel, texte: tool + ' : c\'est un dossier : ' + rel + ' (' + entries.length + ' entree(s)) : ' + (entries.join(', ') || '(vide)') };
}
function estDossier(abs) {
  try { return fs.statSync(abs).isDirectory(); } catch (_) { return false; }
}

// R4-2c : dossiers techniques : jamais une cible de l'agent, sauf si
// l'utilisateur les NOMME dans le message courant.
const DOSSIERS_EXCLUS = ['node_modules', '.git', 'build', 'dist', '.dart_tool', '.gradle', 'target', '__pycache__', '.venv', '.next'];
function dossierExclu(rel, messageCourant) {
  const segs = String(rel || '').replace(/\\/g, '/').split('/').map((x) => x.toLowerCase()).filter(Boolean);
  const msg = String(messageCourant || '').toLowerCase();
  for (const d of DOSSIERS_EXCLUS) {
    if (segs.indexOf(d) !== -1 && msg.indexOf(d) === -1) {
      return { dossier: d, raison: 'le dossier \'' + d + '\' est technique : l agent ne le lit ni ne le modifie sans que vous le nommiez dans votre demande.' };
    }
  }
  return null;
}

// P39-b: not_found is never bare: close files + parent listing (bounded).
function richNotFound(tool, ctx, r, fallbackRel) {
  const hint = pmap.notFoundHint(ctx.root, r.abs);
  return { ok: false, code: 'not_found', error: tool + ': ' + pmap.formatNotFound(r.rel || fallbackRel, hint) };
}

// R1 : un refus dit ce qui est refuse, en francais, sans prefixe d outil
// anglais colle devant une raison francaise. Si la raison est deja un
// "Refus : ..." (boundary), on la rend telle quelle.
const OUTIL_FR = {
  read: 'lecture', list: 'listage', glob: 'recherche de fichiers',
  grep: 'recherche dans les fichiers', write: 'ecriture', edit: 'modification',
  patch: 'application de correctif', append: 'ajout', mkdir: 'creation de dossier',
  delete: 'suppression', rename: 'renommage', copy_project: 'copie du projet',
  bash: 'commande', exec_start: 'commande', restore: 'restauration',
};
function refusOutil(nomOutil, raison) {
  const r = String(raison == null ? '' : raison).trim();
  if (/^Refus\s*:/i.test(r)) return r;
  const nom = OUTIL_FR[String(nomOutil)] || String(nomOutil);
  return 'Refus (' + nom + ') : ' + r;
}
// R23-3 : pendant une correction d audit ("corrige"), un fichier d exemple
// n est JAMAIS modifie. Ce n est pas un secret (voir biz.isTemplateFile) et le
// modele tournait en rond dessus. Hors correction d audit, rien ne change.
function refusFichierExemple(ctx, toolName, rel) {
  if (!ctx || !ctx.autoFix) return null;
  let estModele = false;
  try { estModele = require('./biz').isTemplateFile(rel); } catch (_) { estModele = false; }
  if (!estModele) return null;
  return refusOutil(toolName, 'pendant une correction d audit, un fichier d exemple (.example, .sample, .template, .dist) n est jamais modifie : ' +
    rel + '. Ce n est pas un secret. Il est signale a part et laisse intact. Rien n a ete modifie.');
}

async function hRead(ctx, args, resolved) {
  const file = args.file;
  if (typeof file !== 'string' || !file.trim()) return { ok: false, code: 'bad_args', error: 'read: file requis.' };
  const r = resolved;
  if (!r.ok) return { ok: false, code: r.code, error: refusOutil('read', r.reason) };
  let buf = null;
  if (estDossier(r.abs)) {
    const d = reponseDossier('read', r);
    return { ok: true, data: { rel: d.rel, dir: true, entries: d.entries }, summary: d.texte };
  }
  try { buf = fs.readFileSync(r.abs); }
  catch (_) { return richNotFound('read', ctx, r, '.'); }
  if (buf.length > MAX_READ_BYTES) return { ok: false, code: 'too_big', error: 'read: fichier trop volumineux (' + buf.length + ' octets).' };
  if (!isText(buf)) return { ok: true, data: { rel: r.rel, binary: true, size: buf.length }, summary: 'fichier binaire (' + buf.length + ' octets), contenu non affiche.', markRead: [r.rel] };
  const text = buf.toString('utf8');
  const lines = text.split('\n');
  const offset = Math.max(0, parseInt(args.offset, 10) || 0);
  const limit = Math.min(MAX_READ_LINES, Math.max(1, parseInt(args.limit, 10) || MAX_READ_LINES));
  const slice = lines.slice(offset, offset + limit);
  // P43-3: truncated reads tell the model how to continue (offset/limit).
  // Line numbers are 1-based: next window starts right after this one.
  const cut = offset + limit < lines.length;
  const cont = cut ? ('suite : lignes ' + (offset + limit + 1) + '-' + Math.min(lines.length, offset + 2 * limit)) : '';
  return {
    ok: true,
    data: { rel: r.rel, offset, totalLines: lines.length, truncated: cut, content: slice.join('\n'), continuation: cont || undefined },
    summary: 'lu ' + r.rel + ' (' + slice.length + '/' + lines.length + ' lignes).' + (cont ? ' ' + cont + '.' : ''),
    markRead: [r.rel],
  };
}

async function hList(ctx, args, resolved) {
  const r = resolved;
  if (!r.ok) return { ok: false, code: r.code, error: refusOutil('list', r.reason) };
  let st = null;
  try { st = fs.statSync(r.abs); } catch (_) { return richNotFound('list', ctx, r, '.'); }
  if (!st.isDirectory()) return { ok: false, code: 'not_dir', error: 'list: pas un dossier : ' + r.rel };
  const recursive = args.recursive === true;
  const limit = Math.min(1000, Math.max(1, parseInt(args.limit, 10) || MAX_LIST));
  if (!recursive) {
    let names = [];
    try { names = fs.readdirSync(r.abs); } catch (e) { return { ok: false, code: 'io', error: 'list: ' + String((e && e.message) || e).slice(0, 150) }; }
    names.sort();
    const entries = names.slice(0, limit).map((n) => {
      let t = '?';
      try { const s = fs.statSync(path.join(r.abs, n)); t = s.isDirectory() ? 'dir' : 'file'; } catch (_) {}
      return { name: n, type: t };
    });
    return { ok: true, data: { dir: r.rel || '.', entries, truncated: names.length > limit }, summary: entries.length + ' entrees dans ' + (r.rel || '.') + '.' };
  }
  const w = walkRel(ctx.root, r.abs, limit);
  return { ok: true, data: { dir: r.rel || '.', entries: w.entries, truncated: w.truncated }, summary: w.entries.length + ' entrees (recursif).' };
}

async function hGlob(ctx, args, resolved) {
  const pattern = args.pattern;
  if (typeof pattern !== 'string' || !pattern.trim()) return { ok: false, code: 'bad_args', error: 'glob: pattern requis.' };
  const r = resolved;
  if (!r.ok) return { ok: false, code: r.code, error: refusOutil('glob', r.reason) };
  let re = null;
  try { re = globToRegExp(pattern.trim()); } catch (_) { return { ok: false, code: 'bad_pattern', error: 'glob: motif invalide.' }; }
  const limit = Math.min(1000, Math.max(1, parseInt(args.limit, 10) || MAX_GLOB));
  const w = walkRel(ctx.root, r.abs, Math.max(limit * 2, 500));
  const base = r.rel ? r.rel + '/' : '';
  const matches = [];
  for (const e of w.entries) {
    if (e.type !== 'file') continue;
    const rel = base ? (e.rel.indexOf(base) === 0 ? e.rel : base + e.rel) : e.rel;
    const short = base && rel.indexOf(base) === 0 ? rel.slice(base.length) : rel;
    if (re.test(short) || re.test(rel)) {
      matches.push(rel);
      if (matches.length >= limit) break;
    }
  }
  return { ok: true, data: { pattern, matches, truncated: matches.length >= limit }, summary: matches.length + ' fichiers.' };
}

async function hGrep(ctx, args, resolved) {
  const pattern = args.pattern;
  if (typeof pattern !== 'string' || !pattern) return { ok: false, code: 'bad_args', error: 'grep: pattern requis.' };
  const r = resolved;
  if (!r.ok) return { ok: false, code: r.code, error: refusOutil('grep', r.reason) };
  let re = null;
  try { re = new RegExp(pattern, 'm'); } catch (_) { return { ok: false, code: 'bad_pattern', error: 'grep: expression invalide.' }; }
  const limit = Math.min(500, Math.max(1, parseInt(args.limit, 10) || MAX_GREP));
  const w = walkRel(ctx.root, r.abs, 2000);
  const base = r.rel ? r.rel + '/' : '';
  const matches = [];
  let filesScanned = 0;
  for (const e of w.entries) {
    if (matches.length >= limit) break;
    if (e.type !== 'file') continue;
    if (e.size > MAX_GREP_FILE) continue;
    const rel = base && e.rel.indexOf(base) !== 0 ? base + e.rel : e.rel;
    let buf = null;
    try { buf = fs.readFileSync(path.join(ctx.root, rel)); } catch (_) { continue; }
    if (!isText(buf)) continue;
    filesScanned += 1;
    const lines = buf.toString('utf8').split('\n');
    for (let i = 0; i < lines.length && matches.length < limit; i++) {
      re.lastIndex = 0;
      if (re.test(lines[i])) matches.push({ file: rel, line: i + 1, text: lines[i].slice(0, 200) });
    }
  }
  return { ok: true, data: { pattern, matches, filesScanned, truncated: matches.length >= limit }, summary: matches.length + ' occurrences.' };
}

async function hAppend(ctx, args, resolved) {
  if (typeof args.content !== 'string' || !args.content) return { ok: false, code: 'bad_args', error: 'append: content (string non vide) requis.' };
  const qa2 = quotas.noterEcriture(args.content.length);
  if (!qa2.ok) return { ok: false, code: 'quota', error: qa2.error, aborted: true,
    motif: qa2.motif, valeurAtteinte: qa2.valeurAtteinte, limite: qa2.limite };
  if (args.content.length > 2 * 1024 * 1024) return { ok: false, code: 'too_big', error: 'append: contenu trop volumineux.' };
  const r = resolved;
  if (!r.ok) return { ok: false, code: r.code, error: refusOutil('append', r.reason) };
  let oldText = '';
  let existed = false;
  try {
    const st = fs.statSync(r.abs);
    if (!st.isFile()) return { ok: false, code: 'is_dir', error: 'append refuse : ' + r.rel + ' est un dossier.' };
    existed = true;
    oldText = fs.readFileSync(r.abs, 'utf8');
  } catch (e) {
    if (e && e.code !== 'ENOENT') return { ok: false, code: 'io', error: 'append: lecture impossible.' };
  }
  const next = oldText + (oldText && oldText[oldText.length - 1] !== '\n' ? '\n' : '') + args.content;
  const diff = diffLines(oldText, next);
  try {
    fs.mkdirSync(path.dirname(r.abs), { recursive: true });
    const tmp = r.abs + '.tmp-' + process.pid;
    fs.writeFileSync(tmp, next, 'utf8');
    fs.renameSync(tmp, r.abs);
  } catch (e) { return { ok: false, code: 'io', error: 'append: ' + String((e && e.message) || e).slice(0, 150) }; }
  return { ok: true, data: { rel: r.rel, appended: args.content.length, bytes: next.length },
    summary: existed ? 'ajoute ' + args.content.length + ' octets a ' + r.rel + '.' : 'cree ' + r.rel + ' (' + args.content.length + ' octets).',
    diff, created: existed ? [] : [r.rel], markRead: [r.rel] };
}

async function hMkdir(ctx, args, resolved) {
  const r = resolved;
  if (!r.ok) return { ok: false, code: r.code, error: refusOutil('mkdir', r.reason) };
  try {
    const st = fs.statSync(r.abs);
    if (!st.isDirectory()) return { ok: false, code: 'is_file', error: 'mkdir refuse : ' + r.rel + ' est un fichier.' };
    return { ok: true, data: { rel: r.rel, existed: true }, summary: 'dossier ' + r.rel + ' (existait deja).' };
  } catch (e) {
    if (e && e.code !== 'ENOENT') return { ok: false, code: 'io', error: 'mkdir: ' + String((e && e.message) || e).slice(0, 150) };
  }
  try {
    fs.mkdirSync(r.abs, { recursive: true });
  } catch (e) { return { ok: false, code: 'io', error: 'mkdir: ' + String((e && e.message) || e).slice(0, 150) }; }
  return { ok: true, data: { rel: r.rel, existed: false }, summary: 'cree dossier ' + r.rel + '.' };
}

// P62-D5 (F3): "code une nouvelle version du projet dans un dossier
// voisin". Le modele n a pas a deviner : l agent COPIE lui-meme le projet,
// de facon deterministe, vers un dossier de MEME NIVEAU. Exclusions fixes
// (.git, node_modules, build, dist, .dart_tool) pour ne pas copier des
// dizaines de milliers de fichiers. L ecriture hors du dossier ouvert est
// toujours soumise a une approbation explicite (dangerousTarget renvoie
// 'hors-projet' pour cet outil).
const COPY_EXCLUDE = ['.git', 'node_modules', 'build', 'dist', '.dart_tool'];
const COPY_MAX_FILES = 20000;

function copyProjectTree(fromRoot, toRoot, opts) {
  const exclude = (opts && opts.exclude) || COPY_EXCLUDE;
  const maxFiles = (opts && opts.maxFiles) || COPY_MAX_FILES;
  let files = 0, dirs = 0, bytes = 0, skipped = 0, truncated = false;
  const walk = (rel) => {
    const src = rel ? path.join(fromRoot, rel) : fromRoot;
    let entries = [];
    try { entries = fs.readdirSync(src, { withFileTypes: true }); } catch (_) { return; }
    for (const e of entries) {
      const childRel = rel ? path.join(rel, e.name) : e.name;
      if (exclude.indexOf(e.name) !== -1) { skipped += 1; continue; }
      const s2 = path.join(fromRoot, childRel);
      const d2 = path.join(toRoot, childRel);
      if (e.isDirectory()) {
        try { fs.mkdirSync(d2, { recursive: true }); } catch (_) { return; }
        dirs += 1;
        walk(childRel);
      } else if (e.isFile()) {
        if (files >= maxFiles) { truncated = true; return; }
        try {
          fs.mkdirSync(path.dirname(d2), { recursive: true });
          fs.copyFileSync(s2, d2);
          files += 1;
          try { bytes += fs.statSync(d2).size; } catch (_) {}
        } catch (_) { /* un fichier illisible n arrete pas la copie */ }
      }
    }
  };
  walk('');
  return { files, dirs, bytes, skipped, truncated };
}

async function hCopyProject(ctx, args, resolved) {
  args = args || {};
  const rootAbs = path.resolve(ctx.root);
  const parent = path.dirname(rootAbs);
  const base = path.basename(rootAbs);
  const name = String(args.nom || args.name || (base + '-v2')).replace(/[\\/:*?"<>|]/g, '-').replace(/^\.+/, '').slice(0, 80);
  if (!name) return { ok: false, code: 'bad_args', error: 'copy_project : nom de dossier invalide.' };
  const target = path.resolve(parent, name);
  // Jamais dans le projet lui-meme, jamais sur un dossier existant non vide.
  if (target === rootAbs || target.indexOf(rootAbs + path.sep) === 0) {
    return { ok: false, code: 'bad_target', error: 'copy_project refuse : la cible est dans le projet ouvert (' + target + ').' };
  }
  let exists = false;
  try { exists = fs.readdirSync(target).length > 0; } catch (_) { exists = false; }
  if (exists && args.ecraser !== true) {
    return { ok: false, code: 'exists', error: 'copy_project refuse : ' + target + ' existe deja et n est pas vide (choisis un autre nom ou ecraser=true).' };
  }
  let snap = null;
  try { snap = ckpt.snapshotProject(rootAbs, {}); } catch (_) { snap = null; }
  const r = copyProjectTree(rootAbs, target, { exclude: COPY_EXCLUDE, maxFiles: COPY_MAX_FILES });
  const mb = Math.round((r.bytes / (1024 * 1024)) * 10) / 10;
  const skippedTxt = r.skipped ? ' (' + r.skipped + ' dossier(s) exclu(s) : ' + COPY_EXCLUDE.join(', ') + ')' : '';
  return {
    ok: true,
    data: { from: rootAbs, to: target, nom: name, files: r.files, dirs: r.dirs, bytes: r.bytes,
      excluded: COPY_EXCLUDE, skipped: r.skipped, truncated: r.truncated, snapshot: snap ? Object.keys(snap.files || {}).length : 0 },
    created: [name + '/'],
    summary: 'copie du projet vers ' + target + ' : ' + r.files + ' fichier(s), ' + mb + ' Mo' + skippedTxt +
      (r.truncated ? ' - COPIE PARTIELLE (limite de ' + COPY_MAX_FILES + ' fichiers atteinte).' : '.'),
  };
}

async function hWrite(ctx, args, resolved) {
  if (typeof args.content !== 'string') return { ok: false, code: 'bad_args', error: 'write: content (string) requis.' };
  const qw = quotas.noterEcriture(args.content.length);
  if (!qw.ok) return { ok: false, code: 'quota', error: qw.error, aborted: true,
    motif: qw.motif, valeurAtteinte: qw.valeurAtteinte, limite: qw.limite };
  if (args.content.length > 2 * 1024 * 1024) return { ok: false, code: 'too_big', error: 'write: contenu trop volumineux.' };
  const r = resolved;
  if (!r.ok) return { ok: false, code: r.code, error: refusOutil('write', r.reason) };
  let exists = false;
  try { exists = fs.statSync(r.abs).isFile(); } catch (_) { exists = false; }
  if (exists) {
    // P52: write is CREATE-ONLY (the gate above normally catches this;
    // defense in depth for direct handler callers).
    return { ok: false, code: 'exists', error: 'write cree uniquement : ' + r.rel + ' existe deja. Utilise edit (remplacer un bloc exact) ou append (ajouter a la fin).' };
  }
  try {
    fs.mkdirSync(path.dirname(r.abs), { recursive: true });
    // mkdir -p above could only create inside root: abs is contained, parents too.
    fs.writeFileSync(r.abs, args.content, 'utf8');
  } catch (e) { return { ok: false, code: 'io', error: 'write: ' + String((e && e.message) || e).slice(0, 150) }; }
  return { ok: true, data: { rel: r.rel, overwritten: false, bytes: args.content.length }, summary: 'cree ' + r.rel + '.', created: [r.rel], markRead: [r.rel] };
}

// P53-4: edit is robust to real-world files. Exact match first (unchanged
// contract), then line-ending tolerance (CRLF/LF), then whitespace tolerance,
// then a fuzzy window. When nothing matches, the model gets the REAL lines
// around the probable zone plus concrete alternatives (append / exact line).
function eolOf(text) { return String(text).indexOf('\r\n') !== -1 ? '\r\n' : '\n'; }
function toLF(t) { return String(t).replace(/\r\n/g, '\n'); }

function wordsOf(line) {
  const out = new Set();
  const parts = String(line || '').toLowerCase().match(/[a-z0-9_]+/g) || [];
  for (const w of parts) if (w.length > 1) out.add(w);
  return out;
}

function lineScore(a, b) {
  const A = wordsOf(a);
  const B = wordsOf(b);
  if (!A.size && !B.size) return 0;
  let inter = 0;
  for (const w of A) if (B.has(w)) inter += 1;
  return inter / (A.size + B.size - inter);
}

// Slide the old block over the file; score = mean best per-line similarity.
// Bounded: 8000 file lines, 400 old lines (bigger edits use patch).
function fuzzyPlaces(fileLines, oldLines) {
  const out = [];
  const n = fileLines.length;
  const m = oldLines.length;
  if (!m || m > 400 || n > 8000) return out;
  for (let start = 0; start + m <= n; start++) {
    let sum = 0;
    for (let i = 0; i < m; i++) sum += lineScore(oldLines[i], fileLines[start + i]);
    out.push({ start, score: sum / m });
  }
  out.sort((x, y) => y.score - x.score || x.start - y.start);
  return out;
}

function nearBlock(fileLines, start, eol) {
  const from = Math.max(0, (start || 0) - 2);
  const to = Math.min(fileLines.length, (start || 0) + 6);
  const rows = [];
  for (let i = from; i < to; i++) rows.push(String(i + 1) + '| ' + fileLines[i].slice(0, 160));
  return { from: from + 1, to, text: rows.join('\n') };
}

async function hEdit(ctx, args, resolved) {
  if (typeof args.old !== 'string' || !args.old) return { ok: false, code: 'bad_args', error: 'edit: old (chaine exacte) requis.' };
  if (typeof args.new !== 'string') return { ok: false, code: 'bad_args', error: 'edit: new (string) requis.' };
  const r = resolved;
  if (!r.ok) return { ok: false, code: r.code, error: refusOutil('edit', r.reason) };
  let text = null;
  if (estDossier(r.abs)) {
    const d = reponseDossier('edit', r);
    return { ok: false, code: 'is_dir', error: d.texte + '. Indiquez un fichier, pas un dossier.' };
  }
  try { text = fs.readFileSync(r.abs, 'utf8'); } catch (_) { return richNotFound('edit', ctx, r, '.'); }

  const write = (next, note) => {
    // E4-5 : les octets ecrits comptent pour le quota de session.
    const qe = quotas.noterEcriture(next.length);
    if (!qe.ok) return { ok: false, code: 'quota', error: qe.error, aborted: true,
      motif: qe.motif, valeurAtteinte: qe.valeurAtteinte, limite: qe.limite };
    const diff = diffLines(text, next);
    try {
      const tmp = r.abs + '.tmp-' + process.pid;
      fs.writeFileSync(tmp, next, 'utf8');
      fs.renameSync(tmp, r.abs);
    } catch (e) { return { ok: false, code: 'io', error: 'edit: ' + String((e && e.message) || e).slice(0, 150) }; }
    return { ok: true, data: { rel: r.rel, bytes: next.length, tolerant: !!note }, summary: 'modifie ' + r.rel + ' (1 remplacement' + (note ? ', ' + note : '') + ').', diff, markRead: [r.rel] };
  };

  // 1. exact (historical contract, bit for bit).
  const parts = text.split(args.old);
  const count = parts.length - 1;
  if (count === 1) return write(parts.join(args.new), '');
  if (count > 1) return { ok: false, code: 'ambiguous', error: 'edit: chaine ambigue (' + count + ' occurrences dans ' + r.rel + '). Precisez un bloc unique.' };

  // 2. line-ending tolerance: CRLF file vs LF `old` (or the reverse).
  const lfText = toLF(text);
  const lfOld = toLF(args.old);
  if (lfText !== text && lfText.split(lfOld).length - 1 === 1) {
    const next = lfText.split(lfOld).join(toLF(args.new));
    return write(eolOf(text) === '\r\n' ? next.replace(/\n/g, '\r\n') : next, 'fins de ligne tolerees');
  }

  // 3. whitespace tolerance: compare with runs of spaces/tabs collapsed.
  const fileLines = text.split(/\r?\n/);
  const oldLinesRaw = lfOld.split('\n');
  while (oldLinesRaw.length && !oldLinesRaw[oldLinesRaw.length - 1].trim()) oldLinesRaw.pop();
  const collapse = (l) => String(l).replace(/[ \t]+/g, ' ').trim();
  if (oldLinesRaw.length && oldLinesRaw.length <= fileLines.length) {
    const want = oldLinesRaw.map(collapse).join('\n');
    for (let i = 0; i + oldLinesRaw.length <= fileLines.length; i++) {
      const got = fileLines.slice(i, i + oldLinesRaw.length).map(collapse).join('\n');
      if (got !== want) continue;
      const nextLines = fileLines.slice(0, i).concat(toLF(args.new).split('\n'), fileLines.slice(i + oldLinesRaw.length));
      return write(nextLines.join(eolOf(text) === '\r\n' ? '\r\n' : '\n'), 'espaces toleres');
    }
  }

  // 4. fuzzy window: real files drift by a word or two.
  const places = fuzzyPlaces(fileLines, oldLinesRaw);
  const best = places[0] || null;
  if (best && best.score >= 0.62) {
    const second = places[1];
    if (second && (best.score - second.score) < 0.03) {
      return { ok: false, code: 'ambiguous', error: 'edit: zone ambigue dans ' + r.rel + ' (2 passages ressemblants). Ajoute du contexte a old.' };
    }
    const nextLines = fileLines.slice(0, best.start).concat(toLF(args.new).split('\n'), fileLines.slice(best.start + oldLinesRaw.length));
    return write(nextLines.join(eolOf(text) === '\r\n' ? '\r\n' : '\n'), 'correspondance approchee');
  }

  // 5. honest not_found: the model reads REAL lines and picks an alternative.
  const near = nearBlock(fileLines, best ? best.start : 0, '\n');
  const suggestion = near.text.split('\n').filter((l) => l.split('| ')[1] && l.split('| ')[1].trim()).slice(0, 3)
    .map((l) => l.trim()).join('\n');
  const hint = 'edit: chaine introuvable dans ' + r.rel + '. Lignes reelles autour de la zone probable (L' +
    near.from + '-L' + near.to + ') :\n' + near.text +
    '\nReprends une ligne EXACTE ci-dessus comme old, ou utilise append (ajouter a la fin du fichier).';
  return { ok: false, code: 'not_found', error: hint,
    data: { rel: r.rel, near: near.text, suggestions: ['append', 'edit'], exactLines: suggestion } };
}

async function hPatch(ctx, args) {
  if (typeof args.patch !== 'string' || !args.patch.trim()) return { ok: false, code: 'bad_args', error: 'patch: patch (diff unifie) requis.' };
  const parsed = parsePatch(args.patch);
  if (!parsed.ok) return { ok: false, code: 'bad_patch', error: 'patch: ' + parsed.error };
  // Resolve + read ALL targets first; apply only if every hunk verifies.
  const plan = [];
  for (const f of parsed.files) {
    const newRel = stripAB(f.newPath);
    const oldRel = stripAB(f.oldPath);
    const rel = newRel !== null ? newRel : oldRel;
    if (rel === null) return { ok: false, code: 'bad_patch', error: 'patch: chemin manquant.' };
    const r = resolveInRoot(ctx.root, rel);
    if (!r.ok) return { ok: false, code: r.code, error: 'patch refuse (' + rel.slice(0, 80) + ') : ' + r.reason };
    if (newRel === null) {
      plan.push({ r, action: 'delete' });
      continue;
    }
    let current = null;
    let exists = false;
    try { const st = fs.statSync(r.abs); exists = st.isFile(); } catch (_) { exists = false; }
    if (oldRel === null) {
      if (exists) return { ok: false, code: 'exists', error: 'patch: ' + r.rel + ' existe deja (creation refusee).' };
      current = '';
    } else {
      if (!exists) return { ok: false, code: 'not_found', error: 'patch: fichier introuvable : ' + r.rel };
      try { current = fs.readFileSync(r.abs, 'utf8'); } catch (_) { return { ok: false, code: 'io', error: 'patch: lecture impossible : ' + r.rel }; }
    }
    const applied = applyHunks(current, f.hunks);
    if (!applied.ok) return { ok: false, code: 'mismatch', error: 'patch: ' + r.rel + ' : ' + applied.error };
    plan.push({ r, action: oldRel === null ? 'create' : 'modify', next: applied.text, diff: diffLines(current, applied.text) });
  }
  const touched = [];
  const created = [];
  try {
    for (const p of plan) {
      if (p.action === 'delete') {
        try { fs.unlinkSync(p.r.abs); } catch (_) { return { ok: false, code: 'io', error: 'patch: suppression impossible : ' + p.r.rel }; }
      } else {
        fs.mkdirSync(path.dirname(p.r.abs), { recursive: true });
        const tmp = p.r.abs + '.tmp-' + process.pid;
        fs.writeFileSync(tmp, p.next, 'utf8');
        fs.renameSync(tmp, p.r.abs);
        if (p.action === 'create') created.push(p.r.rel);
      }
      touched.push(p.r.rel + ' (' + p.action + ')');
    }
  } catch (e) { return { ok: false, code: 'io', error: 'patch: ' + String((e && e.message) || e).slice(0, 150) }; }
  return {
    ok: true, data: { files: touched },
    summary: 'patch applique : ' + touched.join(', ') + '.',
    diff: plan.map((p) => '=== ' + p.r.rel + ' (' + p.action + ')\n' + (p.diff || '(supprime)')).join('\n').slice(0, 20000),
    created,
    markRead: plan.filter((p) => p.action !== 'delete').map((p) => p.r.rel),
  };
}

function killTree(child) {
  try {
    if (process.platform !== 'win32' && child.pid) {
      try { process.kill(-child.pid, 'SIGKILL'); return 'pgid'; } catch (_) {}
    }
    try { child.kill('SIGKILL'); } catch (_) {}
    if (process.platform === 'win32' && child.pid) {
      try { execFile('taskkill', ['/PID', String(child.pid), '/T', '/F'], () => {}); } catch (_) {}
    }
    return 'pid';
  } catch (_) { return 'none'; }
}

// P60: the ONE place that knows how to run a shell command. Windows keeps
// cmd.exe (win32 branch); every other platform uses /bin/sh, which exists on
// Linux and macOS. No implicit conversion, no PATH lookup of cmd.exe.
function shellFor(command) {
  if (process.platform === 'win32') {
    return { bin: process.env.ComSpec || 'cmd.exe', args: ['/d', '/s', '/c', command] }; // win32 only
  }
  return { bin: '/bin/sh', args: ['-c', command] };
}

async function hBash(ctx, args, resolved) {
  const command = args.command;
  if (typeof command !== 'string' || !command.trim()) return { ok: false, code: 'bad_args', error: 'bash: command requise.' };
  if (command.length > 8000) return { ok: false, code: 'too_big', error: 'bash: commande trop longue.' };
  const r = resolved;
  if (!r.ok) return { ok: false, code: r.code, error: refusOutil('bash', r.reason) };
  let st = null;
  try { st = fs.statSync(r.abs); } catch (_) { return { ok: false, code: 'not_found', error: 'bash: dossier introuvable.' }; }
  if (!st.isDirectory()) return { ok: false, code: 'not_dir', error: 'bash: pas un dossier.' };
  const asked = parseInt(args.timeoutMs, 10);
  const dflt = isControlCommand(command) ? controlTimeout() : BASH_DEFAULT_TIMEOUT;
  let timeoutMs = Math.min(BASH_MAX_TIMEOUT, Math.max(1000, asked || dflt));
  // E4-5 : le quota de session borne la commande (jamais l'inverse).
  const qc = quotas.avantCommande(timeoutMs);
  if (!qc.ok) return { ok: false, code: 'quota', error: qc.error, aborted: true,
    motif: qc.motif, valeurAtteinte: qc.valeurAtteinte, limite: qc.limite };
  if (qc.timeoutMs) timeoutMs = Math.min(timeoutMs, qc.timeoutMs);
  const qp = quotas.avantProcessus();
  if (!qp.ok) return { ok: false, code: 'quota', error: qp.error, aborted: true,
    motif: qp.motif, valeurAtteinte: qp.valeurAtteinte, limite: qp.limite };
  quotas.noterProcessus();
  const mod = p8();
  let env = mod ? mod.filterSpawnEnv(process.env).env : filterEnvFallback(process.env);
  // P70-F (bug V5) : PATH relu a chaque tour (registre machine + utilisateur),
  // pas le PATH herite du processus. Voir p70/env.js et loop.js.
  try {
    const p70env = require('./p70/env');
    const cp = p70env.childPathNow();
    if (cp) env = Object.assign({}, env, { PATH: cp, Path: cp });
  } catch (_) { /* on garde l'environnement filtre */ }
  const l2 = l2status();
  const shell = shellFor(command);
  const t0 = Date.now();
  return new Promise((resolve) => {
    let child = null;
    let stdout = '';
    let stderr = '';
    let settled = false;
    let timedOut = false;
    const finish = (res) => {
      if (settled) return; settled = true;
      try { clearTimeout(timer); } catch (_) {}
      quotas.libererProcessus();
      const qa = quotas.apresCommande(Date.now() - t0);
      if (!qa.ok) {
        // la duree depasse le quota : la commande est deja finie, mais la
        // session s'arrete et le resultat le DIT (aucun succes silencieux).
        resolve({ ok: false, code: 'quota', error: qa.error, aborted: true,
          motif: qa.motif, valeurAtteinte: qa.valeurAtteinte, limite: qa.limite });
        return;
      }
      resolve(res);
    };
    try {
      child = spawner()(shell.bin, shell.args, {
        cwd: r.abs, env, windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
        detached: process.platform !== 'win32',
      });
    } catch (e) {
      finish({ ok: false, code: 'spawn', error: 'bash: lancement impossible (' + String((e && e.message) || e).slice(0, 120) + ').' });
      return;
    }
    const killHow = { how: null };
    const killer = () => { killHow.how = killTree(child); };
    if (ctx.run) ctx.run.killFns.push(killer);
    if (ctx.sessionKill) ctx.sessionKill.push(killer);
    const timer = setTimeout(() => {
      timedOut = true;
      killer();
      finish({ ok: false, code: 'timeout', error: 'bash: delai depasse (' + timeoutMs + ' ms), processus tue.', summary: 'tuee (timeout).', data: { killed: true, timeoutMs, ms: Date.now() - t0 } });
    }, timeoutMs);
    if (timer && typeof timer.unref === 'function') timer.unref();
    // Drain-and-discard past the caps: never destroy the pipe (that would
    // SIGPIPE the child and lie about its exit code).
    child.stdout.on('data', (c) => { if (stdout.length < 262144) stdout = (stdout + c).slice(0, 262144); });
    child.stderr.on('data', (c) => { if (stderr.length < 65536) stderr = (stderr + c).slice(0, 65536); });
    child.on('error', (e) => finish({ ok: false, code: 'spawn', error: 'bash: ' + String((e && e.message) || e).slice(0, 150) }));
    child.on('exit', (code, signal) => {
      if (timedOut) return;
      const ms = Date.now() - t0;
      const full = stdout + (stderr ? '\n[stderr]\n' + stderr : '');
      let output = full;
      let truncated = false;
      if (output.length > MAX_BASH_BYTES) {
        output = output.slice(0, MAX_BASH_BYTES);
        truncated = true;
      }
      if (ctx.log) {
        try {
          ctx.log.info('bash exec', { level: 'L1', l2via: l2.via || 'none', code, ms, outChars: full.length, truncated, cmd: maskSecrets(command).slice(0, 200) }, ctx.corr);
        } catch (_) {}
      }
      if (code !== 0) {
        finish({ ok: false, code: 'exit_' + code, error: 'bash: sortie ' + code + (signal ? ' (' + signal + ')' : '') + '.\n' + output.slice(-2000), summary: 'sortie ' + code + '.', data: { code, signal, ms, truncated, output } });
        return;
      }
      finish({ ok: true, data: { code: 0, ms, truncated, output }, summary: 'bash ok (' + ms + ' ms).' });
    });
  });
}

// P50-3: long-running processes (live output via exec_poll, exec_stop).
async function hExecStart(ctx, args, resolved) {
  const command = args.command;
  if (typeof command !== 'string' || !command.trim()) return { ok: false, code: 'bad_args', error: 'exec_start: command requise.' };
  if (command.length > 8000) return { ok: false, code: 'too_big', error: 'exec_start: commande trop longue.' };
  const r = resolved;
  if (!r.ok) return { ok: false, code: r.code, error: refusOutil('exec_start', r.reason) };
  let st = null;
  try { st = fs.statSync(r.abs); } catch (_) { return { ok: false, code: 'not_found', error: 'exec_start: dossier introuvable.' }; }
  if (!st.isDirectory()) return { ok: false, code: 'not_dir', error: 'exec_start: pas un dossier.' };
  // E4-5 : quota de processus enfants simultanes.
  const qp2 = quotas.avantProcessus();
  if (!qp2.ok) return { ok: false, code: 'quota', error: qp2.error, aborted: true,
    motif: qp2.motif, valeurAtteinte: qp2.valeurAtteinte, limite: qp2.limite };
  quotas.noterProcessus();
  const started = execMod.startProc({ command, cwd: r.abs, timeoutMs: args.timeoutMs, label: args.label });
  if (!started.ok) { quotas.libererProcessus(); return { ok: false, code: started.code, error: 'exec_start: ' + started.error }; }
  if (ctx.log) {
    try { ctx.log.info('exec start', { id: started.id, pid: started.pid, cmd: maskSecrets(command).slice(0, 200) }, ctx.corr); } catch (_) {}
  }
  // E4-5 : ce processus appartient a la session -> il tombe avec elle.
  if (ctx.sessionKill) ctx.sessionKill.push(() => { try { execMod.stopProc(started.id); } catch (_) {} });
  return { ok: true, data: { id: started.id, pid: started.pid }, summary: 'processus demarre (' + started.id + ').' };
}

async function hExecPoll(ctx, args) {
  const id = args.id;
  if (!execMod.validId(id)) return { ok: false, code: 'bad_args', error: 'exec_poll: id requis.' };
  const p = execMod.pollProc(id);
  // E4-5 : un processus suivi qui n'existe plus rend son jeton de quota.
  if (PROC_QUOTA_LIBERES.has(id) === false && (p.running === false || p.code === 'unknown_proc')) {
    PROC_QUOTA_LIBERES.add(id);
    quotas.libererProcessus();
  }
  if (!p.ok && (p.code === 'bad_args' || p.code === 'unknown_proc')) return { ok: false, code: p.code, error: 'exec_poll: ' + p.error };
  const fresh = (p.out || '') + (p.err ? '\n[stderr]\n' + p.err : '');
  const data = { id, running: p.running, out: p.out || '', err: p.err || '', outBytes: p.outBytes, errBytes: p.errBytes,
    truncated: p.truncated, ms: p.ms, exitCode: p.exitCode, signal: p.signal, timedOut: p.timedOut, killed: p.killed };
  if (p.ok && p.running) return { ok: true, data, summary: 'en cours (' + p.ms + ' ms, +' + fresh.length + ' octets).' };
  if (p.ok && !p.running) {
    try { execMod.reapProcs(); } catch (_) {}
    return { ok: true, data, summary: p.stopped ? 'arrete.' : 'termine (code 0).' };
  }
  // Finished non-zero / timeout: failure WITH diagnostics (feeds the
  // bounded fix loop like a one-shot bash failure).
  const diag = execMod.extractErrors((p.out || '') + '\n' + (p.err || ''));
  data.diagnostics = diag.text;
  try { execMod.reapProcs(); } catch (_) {}
  return { ok: false, code: p.code, error: 'exec_poll: ' + p.error + (diag.text ? '\n' + diag.text.slice(0, 2000) : ''),
    summary: p.code + '.', data };
}

async function hExecStop(ctx, args) {
  const id = args.id;
  if (!execMod.validId(id)) return { ok: false, code: 'bad_args', error: 'exec_stop: id requis.' };
  const s = execMod.stopProc(id);
  if (!s.ok) return { ok: false, code: s.code, error: 'exec_stop: ' + s.error };
  if (ctx.log) {
    try { ctx.log.info('exec stop', { id, stopped: !!s.stopped }, ctx.corr); } catch (_) {}
  }
  return { ok: true, data: { id, stopped: !!s.stopped, already: !!s.already }, summary: s.stopped ? 'processus arrete.' : 'deja termine.' };
}

// P50-4: whole-project generation runs (phases + checks + restore points).
function genRootOf(resolved, tool) {
  if (!resolved.ok) return { ok: false, code: resolved.code, error: tool + ' refuse (dossier) : ' + resolved.reason };
  let st = null;
  try { st = fs.statSync(resolved.abs); } catch (_) { return { ok: false, code: 'not_found', error: tool + ': dossier introuvable.' }; }
  if (!st.isDirectory()) return { ok: false, code: 'not_dir', error: tool + ': pas un dossier.' };
  return { ok: true, root: resolved.abs };
}

async function hGenStart(ctx, args, resolved) {
  const g0 = genRootOf(resolved, 'gen_start');
  if (!g0.ok) return g0;
  const g = genMod.startRun(g0.root, args.goal, args.stack);
  if (!g.ok) return { ok: false, code: 'bad_args', error: 'gen_start: ' + g.error };
  if (ctx.log) { try { ctx.log.info('gen start', { id: g.id }, ctx.corr); } catch (_) {} }
  return { ok: true, data: { id: g.id, phases: genMod.PHASES.slice() }, summary: 'generation demarree (' + g.id + ').' };
}

async function hGenPhase(ctx, args, resolved) {
  const g0 = genRootOf(resolved, 'gen_phase');
  if (!g0.ok) return g0;
  const g = genMod.markPhase(g0.root, args.run, args.phase, args.note);
  if (!g.ok) {
    const code = /^(phase invalide|identifiant|generation)/.test(g.error) ? 'bad_args' : 'gen_failed';
    return { ok: false, code, error: 'gen_phase: ' + g.error };
  }
  if (ctx.log) { try { ctx.log.info('gen phase', { id: args.run, phase: args.phase }, ctx.corr); } catch (_) {} }
  return { ok: true, data: { id: args.run, phase: g.phase, warning: g.warning || null, backup: g.backup },
    summary: 'phase ' + g.phase + ' marquee.' + (g.warning ? ' (' + g.warning + ')' : '') };
}

async function hGenCheck(ctx, args, resolved) {
  const g0 = genRootOf(resolved, 'gen_check');
  if (!g0.ok) return g0;
  const phase = args.phase;
  if (['deps', 'build', 'tests'].indexOf(phase) === -1) return { ok: false, code: 'bad_args', error: 'gen_check: phase deps|build|tests requise.' };
  const command = args.command;
  if (typeof command !== 'string' || !command.trim()) return { ok: false, code: 'bad_args', error: 'gen_check: command requise.' };
  if (command.length > 8000) return { ok: false, code: 'too_big', error: 'gen_check: commande trop longue.' };
  const rr = genMod.buildReport(g0.root, args.run);
  if (!rr.ok) return { ok: false, code: 'bad_args', error: 'gen_check: ' + rr.error };
  const timeoutMs = Math.min(600000, Math.max(5000, parseInt(args.timeoutMs, 10) || 120000));
  const started = execMod.startProc({ command, cwd: g0.root, timeoutMs, label: 'gen:' + String(args.run || '').slice(0, 8) });
  if (!started.ok) return { ok: false, code: started.code, error: 'gen_check: ' + started.error };
  if (ctx.run) ctx.run.killFns.push(() => { try { execMod.stopProc(started.id); } catch (_) {} });
  if (ctx.sessionKill) ctx.sessionKill.push(() => { try { execMod.stopProc(started.id); } catch (_) {} });
  const t0 = Date.now();
  let full = '';
  let p = null;
  for (;;) {
    p = execMod.pollProc(started.id);
    full += (p.out || '') + (p.err || '');
    if (full.length > 262144) full = full.slice(-262144);
    if (!p.running) break;
    await new Promise((r) => setTimeout(r, 200));
  }
  try { execMod.reapProcs(); } catch (_) {}
  const tail = full.slice(-4000);
  genMod.recordCheck(g0.root, args.run, { phase, command, code: p.exitCode, signal: p.signal, timedOut: p.timedOut, ms: Date.now() - t0, tail });
  if (ctx.log) { try { ctx.log.info('gen check', { id: args.run, phase, code: p.exitCode, ms: Date.now() - t0 }, ctx.corr); } catch (_) {} }
  if (p.ok && p.exitCode === 0) {
    return { ok: true, data: { id: args.run, phase, code: 0, ms: Date.now() - t0, tail }, summary: 'check ' + phase + ' reussi.' };
  }
  const diag = execMod.extractErrors(full);
  const code = p.timedOut ? 'timeout' : ('exit_' + p.exitCode);
  return { ok: false, code, error: 'gen_check ' + phase + ': ' + code + '.\n' + (diag.text ? diag.text.slice(0, 2000) : tail),
    summary: 'check ' + phase + ' echoue (' + code + ').', data: { id: args.run, phase, code: p.exitCode, tail } };
}

async function hGenReport(ctx, args, resolved) {
  const g0 = genRootOf(resolved, 'gen_report');
  if (!g0.ok) return g0;
  const g = genMod.buildReport(g0.root, args.run);
  if (!g.ok) return { ok: false, code: 'bad_args', error: 'gen_report: ' + g.error };
  return { ok: true, data: g.report, summary: 'rapport : ' + g.report.verdict.status + '.' };
}

async function hGenRestore(ctx, args, resolved) {
  const g0 = genRootOf(resolved, 'gen_restore');
  if (!g0.ok) return g0;
  const g = genMod.restorePhase(g0.root, args.run, args.phase, { partial: args.partial === true });
  if (!g.ok) {
    const code = /^(phase invalide|identifiant|generation)/.test(g.error) ? 'bad_args' : 'gen_failed';
    return { ok: false, code, error: 'gen_restore: ' + g.error };
  }
  if (ctx.log) { try { ctx.log.info('gen restore', { id: args.run, phase: g.phase, restored: g.restored, deleted: g.deleted }, ctx.corr); } catch (_) {} }
  return { ok: true, data: g, summary: 'restaure a ' + g.phase + ' (' + g.restored + ' fichiers, ' + g.deleted + ' supprimes).' };
}

// P50-5: IDE business tools (analyze, secaudit, mkignore, ci, doctor, sdk).
async function hAnalyze(ctx, args, resolved) {
  const g0 = genRootOf(resolved, 'analyze');
  if (!g0.ok) return g0;
  const r = bizMod.analyze(g0.root);
  if (ctx.log) { try { ctx.log.info('biz analyze', { files: r.files, langs: Object.keys(r.byLang).length, ms: r.ms }, ctx.corr); } catch (_) {} }
  return { ok: true, data: r, summary: 'analyse : ' + r.files + ' fichiers, ' + Object.keys(r.byLang).length + ' langages.' };
}

async function hSecaudit(ctx, args, resolved) {
  const g0 = genRootOf(resolved, 'secaudit');
  if (!g0.ok) return g0;
  const r = bizMod.secaudit(g0.root);
  // Journal: counts + CVE ids only. NEVER finding hints (secret-shaped).
  if (ctx.log) {
    try { ctx.log.info('biz secaudit', { secrets: r.secrets.length, advisories: r.advisories.map((a) => a.cve).slice(0, 20), files: r.secretFiles }, ctx.corr); } catch (_) {}
  }
  return { ok: true, data: r, summary: 'audit : ' + r.secrets.length + ' secret(s), ' + r.advisories.length + ' avis.' };
}

async function hMkignore(ctx, args, resolved) {
  const g0 = genRootOf(resolved, 'mkignore');
  if (!g0.ok) return g0;
  const r = bizMod.mkignore(g0.root, args.stack);
  if (!r.ok) return { ok: false, code: 'bad_args', error: 'mkignore: ' + r.error };
  if (ctx.log) { try { ctx.log.info('biz mkignore', { added: r.added.length, stacks: r.stacks }, ctx.corr); } catch (_) {} }
  return { ok: true, data: r, summary: '.gitignore : ' + r.added.length + ' entree(s) ajoutee(s).' };
}

async function hCi(ctx, args, resolved) {
  const g0 = genRootOf(resolved, 'ci');
  if (!g0.ok) return g0;
  const r = bizMod.ci(g0.root, args.provider);
  if (!r.ok) return { ok: false, code: 'bad_args', error: 'ci: ' + r.error };
  if (ctx.log) { try { ctx.log.info('biz ci', { path: r.path, stacks: r.stacks }, ctx.corr); } catch (_) {} }
  return { ok: true, data: r, summary: 'workflow ecrit : ' + r.path };
}

async function hDoctor(ctx, args) {
  const r = await bizMod.doctor();
  const ok = r.checks.filter((c) => c.status === 'ok').length;
  const err = r.checks.filter((c) => c.status === 'error').length;
  if (ctx.log) { try { ctx.log.info('biz doctor', { ok, err }, ctx.corr); } catch (_) {} }
  return { ok: true, data: r, summary: 'doctor : ' + ok + ' ok, ' + err + ' erreur(s).' };
}

async function hSdk(ctx, args) {
  const op = args.op;
  if (op !== 'status' && op !== 'install') return { ok: false, code: 'bad_args', error: 'sdk: op status|install requise.' };
  if (op === 'status') {
    const r = await bizMod.sdkStatus(args.id);
    if (!r.ok) return { ok: false, code: 'bad_args', error: 'sdk: ' + r.error };
    const n = r.sdks.filter((s) => s.installed).length;
    if (ctx.log) { try { ctx.log.info('biz sdk status', { installed: n, of: r.sdks.length }, ctx.corr); } catch (_) {} }
    return { ok: true, data: r, summary: 'sdk : ' + n + '/' + r.sdks.length + ' installes.' };
  }
  if (!args.id) return { ok: false, code: 'bad_args', error: 'sdk install: id requis.' };
  const r = await bizMod.sdkInstall(args.id, { dry: args.dry === true, timeoutMs: args.timeoutMs });
  if (!r.ok) return { ok: false, code: 'sdk_failed', error: 'sdk install: ' + r.error };
  if (ctx.log) { try { ctx.log.info('biz sdk install', { id: args.id, dry: !!r.dry }, ctx.corr); } catch (_) {} }
  return { ok: true, data: r, summary: r.dry ? 'commande : ' + r.command : 'sdk ' + args.id + ' installe.' };
}

// P50-6: direct calls cannot spawn (no turn context); the loop intercepts.
async function hSubagentDirect(ctx, args) {
  return { ok: false, code: 'loop_only', error: 'subagent : appel direct impossible (boucle agent uniquement).' };
}

async function hTodo(ctx, args) {
  const op = args.op;
  if (['add', 'list', 'done', 'clear'].indexOf(op) === -1) return { ok: false, code: 'bad_args', error: 'todo: op add|list|done|clear requis.' };
  const s = ctx.store.get(ctx.sessionId);
  if (!s) return { ok: false, code: 'not_found', error: 'todo: session introuvable.' };
  if (!s.meta) s.meta = {};
  if (!Array.isArray(s.meta.todos)) s.meta.todos = [];
  if (op === 'list') return { ok: true, data: { todos: s.meta.todos }, summary: s.meta.todos.length + ' taches.' };
  if (op === 'clear') {
    const n = s.meta.todos.length;
    ctx.store.update(ctx.sessionId, (x) => { x.meta.todos = []; });
    return { ok: true, data: { cleared: n }, summary: 'liste effacee (' + n + ').' };
  }
  if (op === 'add') {
    if (typeof args.text !== 'string' || !args.text.trim()) return { ok: false, code: 'bad_args', error: 'todo add: text requis.' };
    if (s.meta.todos.length >= 100) return { ok: false, code: 'too_many', error: 'todo: liste pleine (100).' };
    const item = { id: 't' + (s.meta.todoSeq = (s.meta.todoSeq || 0) + 1), text: args.text.trim().slice(0, 500), done: false, at: new Date().toISOString() };
    ctx.store.update(ctx.sessionId, (x) => { x.meta.todos.push(item); x.meta.todoSeq = s.meta.todoSeq; });
    return { ok: true, data: { item }, summary: 'tache ajoutee (' + item.id + ').' };
  }
  const id = String(args.id || '');
  const it = s.meta.todos.find((t) => t.id === id);
  if (!it) return { ok: false, code: 'not_found', error: 'todo: tache introuvable : ' + id.slice(0, 20) };
  ctx.store.update(ctx.sessionId, (x) => { const f = x.meta.todos.find((t) => t.id === id); if (f) f.done = true; });
  return { ok: true, data: { id }, summary: 'tache terminee (' + id + ').' };
}

// P49-5 / P73-B : suppression. Une SEULE implementation, partagee avec le
// chemin rapide (p70/ops.remove) : elle gere le FICHIER et le DOSSIER RECURSIF,
// produit un plan (chemin, type, nombre de fichiers, taille) affiche avant
// d'agir, passe par la corbeille restaurable et VERIFIE le disque apres.
// Le controle "lu pendant la session" (P49, anti-suppression aveugle) reste
// applique aux fichiers ; pour un dossier la protection est le plan chiffre +
// l'approbation du tour + la corbeille + le refus des cibles protegees.
async function hDelete(ctx, args, resolved) {
  const r = resolved;
  if (!r.ok) return { ok: false, code: r.code, error: refusOutil('delete', r.reason) };
  let st = null;
  try { st = fs.statSync(r.abs); } catch (_) { return richNotFound('delete', ctx, r, '.'); }
  if (st.isFile()) {
    const readFiles = (ctx.session && ctx.session.meta && Array.isArray(ctx.session.meta.readFiles)) ? ctx.session.meta.readFiles : [];
    if (readFiles.indexOf(r.rel) === -1) {
      return { ok: false, code: 'not_read', error: 'delete refuse : ' + r.rel + ' n\'a pas ete lu pendant la session. Lisez-le d\'abord (protection contre les suppressions aveugles).' };
    }
  } else if (!st.isDirectory()) {
    return { ok: false, code: 'not_file', error: 'delete refuse : ' + r.rel + ' n\'est ni un fichier ni un dossier.' };
  }
  let lines = 0;
  if (st.isFile()) {
    try { lines = fs.readFileSync(r.abs, 'utf8').split('\n').length; } catch (_) { lines = 0; }
  }
  const del = require('./p70/ops');
  // P73-B : les cibles protegees du projet (.git, node_modules) exigent une
  // confirmation EXPLICITE, y compris par l'outil : sans elle, refus.
  const PROT = ['.git', 'node_modules'];
  const seg0 = String(r.rel || '').replace(/^[.\/\\]+/, '').split(/[\/\\]/)[0].toLowerCase();
  const cls = (PROT.indexOf('.' + seg0) !== -1 || PROT.indexOf(seg0) !== -1) ? 'protected' : (r.cls || 'project');
  const res = del.remove(r.abs, r.rel, {
    // L'approbation de l'operateur a DEJA ete demandee par la porte du tour
    // (need-approval sur tout outil qui modifie). On ne la redemande pas ici,
    // mais on ne la contourne pas : sans elle, la porte arrete l'appel.
    approve: true,
    confirmProtected: args && args.confirmProtected === true,
    home: ctx.home, sessionId: ctx.sessionId, root: ctx.root, cls: cls,
  });
  if (!res.ok) {
    return { ok: false, code: res.code || 'refused', error: res.text || 'suppression refusee.',
      plan: res.plan || null };
  }
  return {
    ok: true,
    data: { rel: r.rel, kind: res.facts.kind, count: res.facts.count, lines,
      trash: res.__dir || null, checkpoint: res.checkpoint || null, plan: res.plan || null },
    summary: res.text + (st.isFile() ? ' (' + lines + ' lignes)' : ''),
  };
}

// P49-5: rename/move a file. Source: exists + file + read this session.
// Target: resolved in-root, must NOT exist (anti-overwrite), parents made.
// The target counts as created (honest undo removes it on restore).
async function hRename(ctx, args, resolved) {
  const r = resolved;
  if (!r.ok) return { ok: false, code: r.code, error: refusOutil('rename', r.reason) };
  if (typeof args.to !== 'string' || !args.to.trim()) return { ok: false, code: 'bad_args', error: 'rename: to (nouveau chemin) requis.' };
  let st = null;
  try { st = fs.statSync(r.abs); } catch (_) { return richNotFound('rename', ctx, r, '.'); }
  if (!st.isFile()) return { ok: false, code: 'not_file', error: 'rename refuse : ' + r.rel + ' n\'est pas un fichier.' };
  const readFiles = (ctx.session && ctx.session.meta && Array.isArray(ctx.session.meta.readFiles)) ? ctx.session.meta.readFiles : [];
  if (readFiles.indexOf(r.rel) === -1) {
    return { ok: false, code: 'not_read', error: 'rename refuse : ' + r.rel + ' n\'a pas ete lu pendant la session. Lisez-le d\'abord.' };
  }
  const rt = resolveInRoot(ctx.root, require('./workdir').ancrer(ctx.workDir, args.to));
  if (!rt.ok) return { ok: false, code: rt.code, error: refusOutil('rename', rt.reason) };
  let targetExists = false;
  try { targetExists = fs.statSync(rt.abs).isFile() || fs.statSync(rt.abs).isDirectory(); } catch (_) { targetExists = false; }
  if (targetExists) return { ok: false, code: 'exists', error: 'rename refuse : la cible existe deja : ' + rt.rel + '.' };
  try {
    fs.mkdirSync(path.dirname(rt.abs), { recursive: true });
    fs.renameSync(r.abs, rt.abs);
  } catch (e) { return { ok: false, code: 'io', error: 'rename: ' + String((e && e.message) || e).slice(0, 150) }; }
  return { ok: true, data: { from: r.rel, to: rt.rel }, summary: 'renomme ' + r.rel + ' -> ' + rt.rel + '.', created: [rt.rel], markRead: [rt.rel] };
}

// P49-1: final-answer tools. The turn loop intercepts them (termination);
// these handlers are backstops for direct calls (same shape, no effect).
async function hReply(ctx, args) {
  if (typeof args.text !== 'string' || !args.text.trim()) return { ok: false, code: 'bad_args', error: 'reply: text requis.' };
  return { ok: true, data: { chars: args.text.length }, summary: 'reponse finale (' + args.text.length + ' caracteres).' };
}

// P65-E: "delegate" est intercepte par le moteur (delegation deterministe :
// orchestrateur -> executant -> verificateur). Arriver ici signifie que le
// moteur n'a pas pu orchestrer : refus explicite, jamais un faux succes.
async function hDelegate(ctx, args) {
  const steps = Array.isArray(args.steps) ? args.steps : [];
  if (!steps.length && typeof args.consigne !== 'string') {
    return { ok: false, code: 'bad_args', error: 'delegate: consigne (une etape par ligne) ou steps[] requis.' };
  }
  return { ok: false, code: 'delegate_unavailable',
    error: 'delegate: la delegation est orchestree par le moteur (hors de ce chemin). Aucune action effectuee.' };
}

async function hDone(ctx, args) {
  const s = typeof args.summary === 'string' ? args.summary.trim().slice(0, 2000) : '';
  return { ok: true, data: { chars: s.length }, summary: s || 'tache terminee.' };
}

// ---------------------------------------------------------------------------
// P61-7: cibles DANGEREUSES. Supprimer/modifier dans .git, node_modules, ou
// hors du dossier du projet exige une confirmation explicite DISTINCTE, avec
// un avertissement en francais - meme si une approbation generale (session /
// projet) existe deja. Un garde-fou qui peut etre memorise n'en est pas un.
// ---------------------------------------------------------------------------
const DANGER_DIRS = ['.git', 'node_modules'];

function dangerousTarget(ctx, toolName, resolved) {
  // P62-D5: copy_project ecrit un dossier VOISIN (hors du projet ouvert).
  // L approbation est donc toujours demandee, avec un avertissement clair.
  if (toolName === 'copy_project') {
    return { kind: 'hors-projet', warning: 'ATTENTION : copy_project ecrit un NOUVEAU dossier a cote du projet ouvert (' +
      String((resolved && resolved.abs) || '') + '). Rien n est modifie dans le projet ouvert, mais des fichiers sont ecrits hors de lui : confirmation explicite requise.' };
  }
  if (!resolved || !resolved.ok || !resolved.rel) return null;
  const MUT = ['write', 'edit', 'patch', 'append', 'delete', 'rename', 'mkdir'];
  if (MUT.indexOf(toolName) === -1) return null;
  const rel = String(resolved.rel).replace(/\\/g, '/');
  const segs = rel.split('/').map((x) => x.toLowerCase());
  for (const d of DANGER_DIRS) {
    if (segs.indexOf(d) !== -1) {
      return { kind: d, warning: 'ATTENTION : ' + toolName + ' sur ' + rel + ' - ce chemin est DANS ' + d +
        ', que l\'agent ne doit pas toucher sans votre accord explicite. Une approbation generale ne suffit pas.' };
    }
  }
  // Hors du dossier du projet (le boundary le refuse deja ; si une resolution
  // permissive l'a laisse passer, on demande quand meme).
  try {
    const abs = require('path').resolve(resolved.abs);
    const rootAbs = require('path').resolve(ctx.root);
    if (abs !== rootAbs && abs.indexOf(rootAbs + require('path').sep) !== 0) {
      return { kind: 'hors-projet', warning: 'ATTENTION : ' + toolName + ' sur ' + abs +
        ' - ce chemin est HORS du dossier du projet. Confirmation explicite requise.' };
    }
  } catch (_) {}
  return null;
}

// ---------------------------------------------------------------------------
// Tool table: metadata + arg path (for boundary) + handler.
// ---------------------------------------------------------------------------
const TOOLS = {
  read: { description: 'Lit un fichier du projet (borne, tronque). Marque le fichier comme lu.', danger: 'read', mutating: false, pathArg: 'file', defDir: '.', handler: hRead },
  skill: { description: 'Charge les instructions completes d une competence active (nom).', danger: 'read', mutating: false, handler: hSkill },
  extensions_list: { description: 'Liste les extensions configurees (MCP, skills, commandes, agents), une ligne chacune.', danger: 'read', mutating: false, pathArg: null, defDir: null, handler: hExtensionsList },
  extensions_describe: { description: 'Detail d une extension : outils MCP disponibles, skill, commande ou agent.', danger: 'read', mutating: false, pathArg: null, defDir: null, handler: hExtensionsDescribe },
  skill_load: { description: 'Charge le contenu COMPLET d un skill actif (a la demande).', danger: 'read', mutating: false, pathArg: null, defDir: null, handler: hSkillLoad },
  mcp_call: { description: 'Appelle un outil d un serveur MCP (permissions + audit appliques).', danger: 'execute', mutating: true, pathArg: null, defDir: null, handler: hMcpCall },
  task: { description: 'Delegue a un agent personnalise (agent, consigne).', danger: 'execute', mutating: false, pathArg: null, defDir: null, handler: hTask },
  list: { description: 'Liste un dossier du projet (borne).', danger: 'read', mutating: false, pathArg: 'dir', defDir: '.', handler: hList },
  glob: { description: 'Recherche de fichiers par motif (*, ?, **).', danger: 'read', mutating: false, pathArg: 'dir', defDir: '.', handler: hGlob },
  grep: { description: 'Recherche textuelle (regex) dans le projet, bornee.', danger: 'read', mutating: false, pathArg: 'path', defDir: '.', handler: hGrep },
  write: { description: 'Cree un fichier (REFUSE si existant : passe par edit/append).', danger: 'write', mutating: true, pathArg: 'file', defDir: null, handler: hWrite },
  edit: { description: 'Remplace une chaine exacte unique (echec clair si absente ou ambigue).', danger: 'write', mutating: true, pathArg: 'file', defDir: null, handler: hEdit },
  patch: { description: 'Applique un diff unifie strict (multi-fichiers, creation, suppression).', danger: 'write', mutating: true, pathArg: null, defDir: null, handler: hPatch },
  bash: { description: 'Execute une commande (fenetre masquee, delai, sortie tronquee, annulable, sandbox P8 L1).', danger: 'execute', mutating: true, pathArg: 'cwd', defDir: '.', handler: hBash },
  exec_start: { description: 'Demarre un processus long (live: exec_poll, stop: exec_stop, delai).', danger: 'execute', mutating: true, pathArg: 'cwd', defDir: '.', handler: hExecStart },
  exec_poll: { description: 'Sortie nouvelle d un processus (non-zero => echec + diagnostics).', danger: 'read', mutating: false, pathArg: null, defDir: null, handler: hExecPoll },
  exec_stop: { description: 'Arrete un processus exec_start.', danger: 'execute', mutating: true, pathArg: null, defDir: null, handler: hExecStop },
  gen_start: { description: 'Demarre une generation projet (plan->fichiers->deps->build->tests, points retour).', danger: 'execute', mutating: true, pathArg: 'cwd', defDir: '.', handler: hGenStart },
  gen_phase: { description: 'Marque une phase generation (ordre impose, instantane).', danger: 'write', mutating: true, pathArg: 'cwd', defDir: '.', handler: hGenPhase },
  gen_check: { description: 'Execute un check generation (deps|build|tests) et enregistre le code reel.', danger: 'execute', mutating: true, pathArg: 'cwd', defDir: '.', handler: hGenCheck },
  gen_report: { description: 'Rapport generation honnete (TERMINE seulement si verifie).', danger: 'read', mutating: false, pathArg: 'cwd', defDir: '.', handler: hGenReport },
  gen_restore: { description: 'Restaure le projet a une phase generation (point retour).', danger: 'write', mutating: true, pathArg: 'cwd', defDir: '.', handler: hGenRestore },
  analyze: { description: 'Analyse la structure du projet (langages, manifestes, tests, TODO).', danger: 'read', mutating: false, pathArg: 'cwd', defDir: '.', handler: hAnalyze },
  secaudit: { description: 'Audit securite : secrets exposes + dependances vulnerees (base embarquee).', danger: 'read', mutating: false, pathArg: 'cwd', defDir: '.', handler: hSecaudit },
  mkignore: { description: 'Genere/fusionne .gitignore selon la stack (jamais de suppression).', danger: 'write', mutating: true, pathArg: 'cwd', defDir: '.', handler: hMkignore },
  ci: { description: 'Genere un workflow CI selon la stack (refuse d ecraser).', danger: 'write', mutating: true, pathArg: 'cwd', defDir: '.', handler: hCi },
  doctor: { description: 'Controle l environnement (outils, backend, runtime, systeme).', danger: 'read', mutating: false, pathArg: null, defDir: null, handler: hDoctor },
  sdk: { description: 'SDK : status (sondes) ou install (Windows/winget, dry possible).', danger: 'execute', mutating: true, pathArg: null, defDir: null, handler: hSdk },
  subagent: { description: 'Deleque a un/des sous-agent(s) : task (1 enfant) ou tasks[] (parallele x3).', danger: 'execute', mutating: false, pathArg: null, defDir: null, handler: hSubagentDirect },
  todo: { description: 'Liste de taches de session (add/list/done/clear).', danger: 'read', mutating: false, pathArg: null, defDir: null, handler: hTodo },
  delete: { description: 'Supprime un fichier OU un dossier du projet (lecture prealable requise pour un fichier, confirmation operateur, annulable via instantane).', danger: 'write', mutating: true, pathArg: 'file', defDir: null, handler: hDelete },
  rename: { description: 'Renomme/deplace un fichier (lecture prealable requise, cible neuve, confirmation, annulable).', danger: 'write', mutating: true, pathArg: 'from', defDir: null, handler: hRename },
  append: { description: 'Ajoute du texte a la fin d\'un fichier (cree le fichier si absent).', danger: 'write', mutating: true, pathArg: 'file', defDir: null, handler: hAppend },
  mkdir: { description: 'Cree un dossier (parents inclus, idempotent).', danger: 'write', mutating: true, pathArg: 'dir', defDir: null, handler: hMkdir },
  copy_project: { description: 'Copie tout le projet vers un dossier voisin (meme niveau), sans .git/node_modules/build/dist. Reponse a "nouvelle version du projet dans un dossier different".', danger: 'write', mutating: true, pathArg: null, defDir: null, handler: hCopyProject, outside: true },
  git_branch: { description: 'Branche git courante du projet (lecture).', danger: 'read', mutating: false, pathArg: 'cwd', defDir: '.', handler: hGitBranch },
  git_commit: { description: 'Commit git des fichiers SUIVIS (git add -u), message obligatoire, sous approbation.', danger: 'write', mutating: true, pathArg: 'cwd', defDir: '.', handler: hGitCommit },
  git_diff: { description: 'Diff git du projet (lecture, --stat ; fichier optionnel).', danger: 'read', mutating: false, pathArg: 'cwd', defDir: '.', handler: hGitDiff },
  git_status: { description: 'Statut git du projet (lecture, porcelain).', danger: 'read', mutating: false, pathArg: 'cwd', defDir: '.', handler: hGitStatus },
  run_tests: { description: 'Lance les tests du projet avec la commande REELLE lue dans son manifeste.', danger: 'execute', mutating: true, pathArg: 'cwd', defDir: '.', handler: hRunTests },
  rerun_failed_test: { description: 'Relance UNIQUEMENT le dernier test echoue (registre local ; refuse si la cible n est pas determinable).', danger: 'execute', mutating: true, pathArg: 'cwd', defDir: '.', handler: hRerunFailed },
  format_project: { description: 'Formate le projet avec le formateur DEJA installe (jamais de telechargement).', danger: 'write', mutating: true, pathArg: 'cwd', defDir: '.', handler: hFormatProject },
  search_replace: { description: 'Chercher-remplacer dans le projet : apercu complet ; ecriture seulement avec apply=true (transaction tout-ou-rien).', danger: 'write', mutating: true, pathArg: 'cwd', defDir: '.', handler: hSearchReplace },
  dep_add: { description: 'Ajoute une dependance au MANIFESTE (aucune installation, aucun reseau).', danger: 'write', mutating: true, pathArg: 'cwd', defDir: '.', handler: hDepAdd },
  dep_remove: { description: 'Retire une dependance du MANIFESTE (aucune installation, aucun reseau).', danger: 'write', mutating: true, pathArg: 'cwd', defDir: '.', handler: hDepRemove },
  rename_symbol: { description: 'Renomme un symbole dans TOUT le projet : apercu complet ; ecriture seulement avec apply=true (transaction tout-ou-rien).', danger: 'write', mutating: true, pathArg: 'cwd', defDir: '.', handler: hRenameSymbol },
  reply: { description: 'Reponse finale (termine le tour, sans modification).', danger: 'read', mutating: false, pathArg: null, defDir: null, handler: hReply },
  done: { description: 'Tache terminee (termine le tour, sans modification).', danger: 'read', mutating: false, pathArg: null, defDir: null, handler: hDone },
  // P65-E: delegation deterministe (orchestrateur -> executant -> verificateur).
  delegate: { description: 'Delegue des etapes : executant (contexte isole) puis verificateur du diff avant application.', danger: 'read', mutating: false, pathArg: null, defDir: null, handler: hDelegate },
  // P59-A: platform tools. Registered here (so /tools, the registry and the
  // journal see them) but NEVER all exposed at once: toOpenAISchema adds only
  // the subset chosen by the pre-router (router.js), max 6 per turn.
};

// P59-A: platform bridge tools (security audit, project analysis, devops,
// doctor, environment, logs, runtime, licence). Their handler is dispatched in
// executeTool (executePlatform) because one wrapper serves all of them.
for (const _pn of platformMod.TOOL_NAMES) {
  const _sp = platformMod.SPECS[_pn];
  TOOLS[_pn] = {
    description: _sp.description,
    danger: _sp.mutating ? 'write' : 'read',
    mutating: !!_sp.mutating,
    pathArg: null, defDir: null, platform: true,
    handler: async () => ({ ok: false, code: 'platform_dispatch', error: 'outil plateforme : dispatch interne' }),
  };
}
function platformToolNames() { return platformMod.TOOL_NAMES.slice(); }

function toolNames() { return Object.keys(TOOLS); }

// P57-1: cinq outils d'extensions n'entrent dans le profil complet que si le
// contexte peut les payer. Mesure : +5 schemas (~1560 car.) suffisaient a
// saturer un tour "full" en 4096 (P26-E2). En dessous de ce seuil, l'agent
// garde exactement les outils d'avant P57 et decouvre les extensions par
// extensions_list/mcp_call quand un appel explicite arrive... ces outils
// n'existant plus, il ne les propose simplement pas.
const EXT_TOOLS = ['extensions_list', 'extensions_describe', 'skill_load', 'mcp_call', 'task'];
// E4-6 : les capacites deterministes du projet sont executees par le MOTEUR
// (capabilities2 + chemin normal), pas proposees au modele. Les exclure de la
// surface par defaut garde le contrat par PROFIL inchange (13 / 30 / 35) et
// evite qu'un petit modele choisisse "run_tests" a la place du moteur.
const PROJET_TOOLS = ['run_tests', 'rerun_failed_test', 'format_project', 'git_status',
  'git_diff', 'git_branch', 'git_commit', 'search_replace', 'dep_add', 'dep_remove',
  'rename_symbol'];
const EXT_MIN_CTX = 8192;

function toOpenAISchema(profile, ctxTokens, opts) {
  const str = (d) => ({ type: 'string', description: d });
  const small = profile === 'small';
  // P59-B: platform tools are NEVER part of the default surface. The
  // pre-router picks at most 6 of them for the turn and passes them here.
  const routed = (opts && Array.isArray(opts.platformTools) ? opts.platformTools : [])
    .filter((n) => platformMod.isPlatformTool(n)).slice(0, 6);
  let names = small ? profiles.profileTools('small') : toolNames().filter((n) => n !== 'todo' &&
    !platformMod.isPlatformTool(n) && PROJET_TOOLS.indexOf(n) === -1); // P52: the model never manages todos (registry-only tool).
  if (!small && Number.isFinite(ctxTokens) && ctxTokens < EXT_MIN_CTX) {
    names = names.filter((n) => EXT_TOOLS.indexOf(n) === -1);
  }
  if (routed.length) names = names.concat(routed);
  const schemas = {
    read: { file: str('Project-relative file path.'), offset: { type: 'integer' }, limit: { type: 'integer' } },
    skill: { name: str('Skill name (or scope/name).') },
    extensions_list: { kind: str('mcp|skill|command|agent (default: all).') },
    extensions_describe: { name: str('Extension name.') },
    skill_load: { name: str('Skill name (must be active).') },
    mcp_call: { serveur: str('MCP server name.'), outil: str('Tool name on that server.'), arguments: { type: 'object', description: 'Tool arguments.' } },
    task: { agent: str('Custom agent name.'), consigne: str('Instruction for the sub-agent.') },
    list: { dir: str('Project-relative directory (default root).'), recursive: { type: 'boolean' }, limit: { type: 'integer' } },
    glob: { pattern: str('Glob pattern, e.g. src/**/*.js.'), dir: str('Base directory.'), limit: { type: 'integer' } },
    grep: { pattern: str('Regular expression.'), path: str('File or directory to search.'), limit: { type: 'integer' } },
    write: { file: str('Project-relative file path.'), content: str('Full new content.') },
    edit: { file: str('Project-relative file path.'), old: str('Exact unique string to replace.'), new: str('Replacement.') },
    patch: { patch: str('Unified diff text.') },
    bash: { command: str('Shell command.'), cwd: str('Working directory.'), timeoutMs: { type: 'integer' } },
    exec_start: { command: str('Shell command.'), cwd: str('Working directory.'), timeoutMs: { type: 'integer' }, label: str('Label.') },
    exec_poll: { id: str('Process id.') },
    exec_stop: { id: str('Process id.') },
    gen_start: { goal: str('Project goal.'), stack: str('Stack, e.g. node.'), cwd: str('Working directory.') },
    gen_phase: { run: str('Generation id.'), phase: str('plan|files|deps|build|tests.'), note: str('Note.'), cwd: str('Working directory.') },
    gen_check: { run: str('Generation id.'), phase: str('deps|build|tests.'), command: str('Shell command.'), timeoutMs: { type: 'integer' }, cwd: str('Working directory.') },
    gen_report: { run: str('Generation id.'), cwd: str('Working directory.') },
    gen_restore: { run: str('Generation id.'), phase: str('start|plan|files|deps|build|tests.'), partial: { type: 'boolean' }, cwd: str('Working directory.') },
    analyze: { cwd: str('Working directory.') },
    secaudit: { cwd: str('Working directory.') },
    mkignore: { stack: str('node|python|java|go|rust|dotnet|dart (default: detect).'), cwd: str('Working directory.') },
    ci: { provider: str('github|gitlab (default github).'), cwd: str('Working directory.') },
    doctor: {},
    sdk: { op: str('status|install.'), id: str('Sdk id.'), dry: { type: 'boolean' }, timeoutMs: { type: 'integer' } },
    subagent: { task: str('Task for one child.'), focus: str('Context for the child.'), readonly: { type: 'boolean' }, maxRounds: { type: 'integer' }, tasks: { type: 'array' } },
    todo: { op: str('add|list|done|clear.'), text: str('Task text (add).'), id: str('Task id (done).') },
    delete: { file: str('Project-relative file OR folder path to delete (a file must have been read first).') },
    rename: { from: str('Project-relative source path (must have been read).'), to: str('New project-relative path (must not exist).') },
    append: { file: str('Project-relative file path.'), content: str('Text to add at the end.') },
    mkdir: { dir: str('Project-relative directory to create.') },
    reply: { text: str('Final answer text (ends the turn).') },
    done: { summary: str('Short summary of what changed (optional, ends the turn).') },
  delegate: { consigne: str('Etapes a deleguer, une par ligne (max 8).'),
    steps: { type: 'array', description: 'Liste d etapes (alternative a consigne).', items: { type: 'string' } } },
  };
  // P59-A: platform tool schemas (same props the bridge documents).
  for (const pn of platformMod.TOOL_NAMES) {
    schemas[pn] = platformMod.SPECS[pn].props || {};
  }
  const required = { extensions_describe: ['name'], skill_load: ['name'], mcp_call: ['serveur', 'outil'], task: ['agent', 'consigne'], read: ['file'], glob: ['pattern'], grep: ['pattern'], write: ['file', 'content'], edit: ['file', 'old', 'new'], patch: ['patch'], bash: ['command'], exec_start: ['command'], exec_poll: ['id'], exec_stop: ['id'], gen_start: ['goal'], gen_phase: ['run', 'phase'], gen_check: ['run', 'phase', 'command'], gen_report: ['run'], gen_restore: ['run', 'phase'], sdk: ['op'], todo: ['op'], delete: ['file'], rename: ['from', 'to'], append: ['file', 'content'], mkdir: ['dir'], reply: ['text'] };
  return names.map((n) => ({ type: 'function', function: { name: n, description: (small && profiles.TERSE[n]) || TOOLS[n].description, parameters: { type: 'object', properties: schemas[n], required: required[n] || [] } } }));
}

function markReadFiles(ctx, rels) {
  if (!rels || !rels.length) return;
  try {
    ctx.store.update(ctx.sessionId, (s) => {
      if (!s.meta) s.meta = {};
      if (!Array.isArray(s.meta.readFiles)) s.meta.readFiles = [];
      for (const r of rels) {
        if (s.meta.readFiles.indexOf(r) === -1) s.meta.readFiles.push(r);
      }
      while (s.meta.readFiles.length > 500) s.meta.readFiles.shift();
    });
  } catch (_) {}
  // P49: the store is file-backed, so ctx.session would stay stale for the
  // rest of the turn and a same-turn write after read would be refused
  // (not_read). Refresh the in-memory snapshot (proven by probe + test).
  try {
    const fresh = ctx.store.get(ctx.sessionId);
    if (fresh) ctx.session = fresh;
  } catch (_) {}
}

// ---------------------------------------------------------------------------
// P54-2: load ONE skill's full instructions on demand (name, or scope/name).
// The context only carries descriptions; the body is fetched here, capped.
// ---------------------------------------------------------------------------
// P57(1): decouverte d'extensions. Les outils restent COURTS (nom + une ligne)
// pour ne pas saturer le contexte d'un petit modele ; le contenu complet n'est
// charge qu'a la demande (skill_load, extensions_describe).
// ---------------------------------------------------------------------------
async function hExtensionsList(ctx, args) {
  const kind = String(args.kind || '').trim().toLowerCase();
  let inv = null;
  try { inv = extMod.inventory(ctx.home, ctx.root); } catch (e) {
    return { ok: false, code: 'io', error: 'extensions_list : ' + String((e && e.message) || e).slice(0, 120) };
  }
  const KEYS = { mcp: 'mcp', skill: 'skills', command: 'commands', agent: 'agents' };
  const pick = (k) => (kind && kind !== k ? [] : (inv[KEYS[k]] || []));
  const lines = [];
  for (const m of pick('mcp')) lines.push('mcp ' + m.name + (m.enabled ? '' : ' (desactive)') + ' : ' + m.toolCount + ' outils');
  for (const k of pick('skill')) lines.push('skill ' + k.name + (k.active ? '' : ' (inactif)') + ' : ' + k.description);
  for (const c of pick('command')) lines.push('commande /' + c.name + ' : ' + c.description);
  for (const a of pick('agent')) { if (!a.builtin) lines.push('agent ' + a.name + ' : ' + a.description); }
  extMod.audit(ctx.home, { kind: 'discover', op: 'list', ok: true, filter: kind, n: lines.length });
  if (!lines.length) {
    return { ok: true, data: { entries: [], summary: extMod.summary(ctx.home, ctx.root) },
      summary: 'aucune extension configuree (page Agent Extensions).' };
  }
  return { ok: true, data: { entries: lines.slice(0, extMod.MAX_INVENTORY), summary: extMod.summary(ctx.home, ctx.root) },
    summary: lines.length + ' extensions ; detail : extensions_describe(nom).' };
}

async function hExtensionsDescribe(ctx, args) {
  const name = String(args.name || '').trim();
  let d = null;
  try { d = extMod.describe(ctx.home, ctx.root, name); } catch (e) {
    return { ok: false, code: 'io', error: 'extensions_describe : ' + String((e && e.message) || e).slice(0, 120) };
  }
  // P57-1: si l'exposition n'est pas encore listee, on decouvre les outils du
  // serveur A LA DEMANDE (une seule liste, bornee), pour que le modele sache
  // ce qu'il peut appeler.
  if (d.ok && d.kind === 'mcp' && (!d.tools || !d.tools.length)) {
    try {
      const listed = await mcpMod.listTools(ctx.home, name, null);
      const names = (listed || []).map((t) => (t && t.name) || '').filter(Boolean);
      if (names.length) { d.tools = names.slice(0, 24); d.discovered = true; }
    } catch (e) {
      d.offline = true;
      d.offlineReason = String((e && e.message) || e).slice(0, 160);
    }
  }
  extMod.audit(ctx.home, { kind: 'discover', op: 'describe', name: name.slice(0, 60), ok: !!d.ok, code: d.code || 'ok' });
  if (!d.ok) return { ok: false, code: d.code || 'not_found', error: d.error };
  return { ok: true, data: d, summary: d.kind + ' ' + d.name + ' : ' + String(d.description || '').slice(0, 120) };
}

async function hSkillLoad(ctx, args) {
  const name = String(args.name || '').trim();
  if (!name) return { ok: false, code: 'bad_args', error: 'skill_load: name requis.' };
  const r = extMod.loadSkill(ctx.home, ctx.root, name);
  if (!r.ok) return { ok: false, code: r.code, error: r.error };
  return { ok: true, data: { name: r.name, scope: r.scope, chars: r.text.length, content: r.text },
    summary: 'skill ' + r.scope + '/' + r.name + ' charge (' + r.text.length + ' caracteres).' };
}

/** Annotations declarees par le serveur pour un outil (si deja listees). */
function annotationsDe(ctx, server, tool) {
  try {
    const mcpMod = require('./mcp');
    const clients = (mcpMod._clients instanceof Map) ? mcpMod._clients : new Map();
    const c = clients.get(String(server));
    const list = (c && c.tools) || [];
    const t = list.filter((x) => String((x && x.name) || '') === String(tool))[0];
    return (t && t.annotations) || {};
  } catch (_) { return {}; }
}

async function hMcpCall(ctx, args) {
  const server = String(args.serveur || args.server || '').trim();
  const tool = String(args.outil || args.tool || '').trim();
  const callArgs = (args.arguments && typeof args.arguments === 'object') ? args.arguments
    : ((args.args && typeof args.args === 'object') ? args.args : {});
  // P57-6: permissions et politique appliquees a CHAQUE appel ; l audit est
  // ecrit par le registre, la sortie est masquee.
  const permCheck = (desc) => {
    try {
      return perm.check({ tool: 'mcp', pattern: { kind: 'mcptool', text: (desc.server + '/' + desc.name).slice(0, 300) },
        p8verdict: null, denyList: null,
        sessionRules: ctx.sessionRules || new Set(), projectRules: ctx.projectRules || new Set() });
    } catch (_) { return { decision: 'ask' }; }
  };
  // E4-8 : le moteur classe l appel (lecture / ecriture, dans ou hors projet)
  // et en tire l annonce d annulation affichee AVANT execution.
  let clas = null;
  try { clas = mcpSafety.classer({ server, tool, args: callArgs, root: ctx.root, annotations: annotationsDe(ctx, server, tool) }); }
  catch (_) { clas = { ecrit: true, portee: 'hors-projet', annulable: 'non', horsProjet: [], raisons: ['classification impossible : ecrivant par precaution'] }; }
  const ann = mcpSafety.annonce(clas);
  let photo = null;
  const avantExecution = async () => {
    if (!clas.ecrit) return { ok: true };
    // un seul instantane par tour suffit (l undo pointe sur l etat d avant) ;
    // on le prend ici, donc AVANT l appel, jamais apres.
    if (ctx.run && ctx.run.mcpSnapshotOk) return { ok: true };
    photo = mcpSafety.photographier(ctx);
    if (photo.ok) {
      if (ctx.run) ctx.run.mcpSnapshotOk = true;
      if (ctx.log) {
        try { ctx.log.info('mcp-snapshot', { session: ctx.sessionId, nom: photo.nom, fichiers: photo.fichiers }, ctx.corr); } catch (_) {}
      }
    }
    return photo;
  };
  const r = await extMod.callMcp(ctx, server, tool, callArgs,
    { perm: { check: permCheck }, log: ctx.log, corr: ctx.corr, meta: mcpSafety.auditMeta(clas),
      avantExecution: avantExecution,
      preApproved: ctx.preApproved === true || args.preApproved === true });
  if (r.code === 'need-approval') {
    const request = {
      id: 'appr-' + Date.now().toString(36) + '-' + Math.floor(Math.random() * 0xffff).toString(16),
      sessionId: ctx.sessionId, tool: 'mcp_call',
      pattern: { kind: 'mcptool', text: (server + '/' + tool).slice(0, 300) },
      at: new Date().toISOString(),
      summary: 'MCP ' + server + ' : ' + tool + ' - ' + ann.titre,
      diff: null, args: cappedArgs('mcp_call', callArgs), deploy: false,
      // E4-8 : le detail de ce qui est annulable est joint a la demande,
      // donc visible AVANT que l utilisateur approuve.
      portee: clas.portee, annulable: clas.annulable, nonAnnulable: ann.nonAnnulable,
      horsProjet: clas.horsProjet, annulation: ann,
    };
    return { status: 'need-approval', request };
  }
  if (!r.ok) {
    // Serveur hors ligne ou en erreur : message clair, le tour CONTINUE.
    return { ok: false, code: r.code || 'mcp_error',
      error: 'MCP ' + server + '/' + tool + ' : ' + String(r.error || 'echec').slice(0, 300) };
  }
  return { ok: true,
    data: { server, tool, ms: r.ms || 0, text: r.text, portee: clas.portee,
      annulable: clas.annulable, nonAnnulable: ann.nonAnnulable,
      instantane: photo && photo.ok ? photo.nom : null },
    summary: 'MCP ' + server + ' : ' + tool + ' -> ' + r.text.length + ' caracteres ('
      + (r.ms || 0) + ' ms).' + (clas.ecrit ? (ann.nonAnnulable ? ' NON ANNULABLE hors projet.'
        : ' Annulable : instantane ' + String((photo && photo.nom) || 'du tour prise avant l appel') + '.') : ' Lecture seule.') };
}

async function hTask(ctx, args) {
  // P57-3: sous-agent nomme. Le cablage reel vit dans loop.js (boucle agent) :
  // ici on refuse proprement un appel direct, comme subagent.
  const agent = String(args.agent || '').trim();
  const consigne = String(args.consigne || args.task || '').trim();
  if (!agent || !consigne) return { ok: false, code: 'bad_args', error: 'task: agent et consigne requis.' };
  return { ok: false, code: 'loop_only', error: 'task : traite par la boucle agent (sous-agent ' + agent + ').' };
}

async function hSkill(ctx, args) {
  const name = String(args.name || '').trim();
  if (!name) return { ok: false, code: 'bad_args', error: 'skill: name requis.' };
  let r = null;
  try { r = skillsMod.loadSkillText(ctx.home, ctx.root, name); } catch (e) { r = { ok: false, code: 'io', error: String((e && e.message) || e).slice(0, 120) }; }
  if (!r.ok) return { ok: false, code: r.code, error: r.error };
  // The FULL body travels in `data.content` (that is what the model receives);
  // the context only carried the description, so this is the on-demand load.
  return { ok: true, data: { name: r.name, scope: r.scope, chars: r.text.length, content: r.text },
    summary: 'competence ' + r.scope + '/' + r.name + ' chargee (' + r.text.length + ' caracteres).' };
}

// MCP tool path (P26-e): mcp__server__tool. Admin allowlist first
// (fail-closed, operator rules cannot override), then the standard
// permission system, then the stdio call. MCP side effects live outside
// project snapshots: no undo is claimed for them.
// ---------------------------------------------------------------------------
async function executeMcpTool(ctx, toolName, args, opts, t0) {
  const rest = String(toolName).slice(5);
  const cut = rest.indexOf('__');
  const server = cut === -1 ? '' : rest.slice(0, cut);
  const tool = cut === -1 ? '' : rest.slice(cut + 2);
  if (!server || !tool) {
    return { status: 'error', reason: 'nom d\'outil MCP invalide : ' + String(toolName).slice(0, 60), code: 'bad_args' };
  }
  // R1 : pas de projet ouvert -> refus nomme, jamais un message technique.
  if (!ctx.root) {
    const msgOuvrir = (() => { try { return require('./boundary').MSG_OUVRIR; } catch (_) { return 'Aucun projet ouvert : ouvrez un dossier de projet (Fichier > Ouvrir un dossier), puis relancez.'; } })();
    return { status: 'denied', reason: msgOuvrir + ' Rien n a ete modifie.', code: 'no_project' };
  }
  {
    let cfgE = null;
    try { cfgE = mcpMod.loadConfig(ctx.home)[server]; } catch (_) { cfgE = null; }
    if (!cfgE) {
      const reason = 'serveur MCP inconnu : ' + server + ' (Agent Extensions > MCP).';
      recordCall(ctx, toolName, args, false, 'mcp_unknown', Date.now() - t0, reason);
      return { status: 'error', reason, code: 'mcp_unknown' };
    }
    if (!mcpMod.isEnabled(cfgE)) {
      const reason = 'serveur MCP desactive : ' + server + ' (activez-le dans Agent Extensions > MCP).';
      recordCall(ctx, toolName, args, false, 'mcp_disabled', Date.now() - t0, reason);
      return { status: 'denied', reason, code: 'mcp_disabled' };
    }
  }
  if (!mcpMod.isAllowed(ctx.home, server, tool)) {
    const reason = 'outil MCP non autorise (liste administrateur) : ' + server + '/' + tool;
    recordCall(ctx, toolName, args, false, 'mcp_not_allowed', Date.now() - t0, reason);
    if (ctx.log) { try { ctx.log.info('tool mcp-refused', { session: ctx.sessionId, server, tool }, ctx.corr); } catch (_) {} }
    return { status: 'denied', reason, code: 'mcp_not_allowed' };
  }
  const pattern = { kind: 'mcptool', text: (server + '/' + tool).slice(0, 300) };
  // P54-1: the per-tool decision from the Agent Extensions page wins over the
  // generic prompt: "allow" runs without asking, "deny" is refused here.
  const decision = mcpMod.toolDecision(ctx.home, server, tool);
  if (decision === 'deny') {
    const reason = 'outil MCP refuse par la politique : ' + server + '/' + tool + ' (Agent Extensions > MCP).';
    recordCall(ctx, toolName, args, false, 'mcp_denied_rule', Date.now() - t0, reason);
    return { status: 'denied', reason, code: 'mcp_denied_rule' };
  }
  if (decision === 'allow') {
    const journalA = (msg) => {
      if (ctx.log) { try { ctx.log.info('mcp', { session: ctx.sessionId, msg: String(msg).slice(0, 300) }, ctx.corr); } catch (_) {} }
    };
    let resA = null;
    try {
      resA = await mcpMod.callTool(ctx.home, server, tool, args, {}, journalA);
    } catch (e) {
      const code = (e && e.code) || 'mcp_error';
      const reason = 'MCP ' + server + '/' + tool + ' : ' + String((e && e.message) || e).slice(0, 200);
      const callA = recordCall(ctx, toolName, args, false, code, Date.now() - t0, reason);
      callA.error = reason;
      return { status: 'error', reason, code, call: callA };
    }
    const callA = recordCall(ctx, toolName, args, !!resA.ok, resA.ok ? 'ok' : 'mcp_error', resA.ms,
      'MCP ' + server + '/' + tool + ' (' + resA.ms + 'ms, autorise)');
    callA.result = resA.ok ? String(resA.text || '').slice(0, 8000) : null;
    if (!resA.ok) { callA.error = String(resA.text || 'echec MCP.').slice(0, 500); return { status: 'error', reason: callA.error, code: 'mcp_error', call: callA }; }
    return { status: 'done', call: callA };
  }
  const chk = perm.check({ tool: 'mcp', pattern, p8verdict: null, denyList: null,
    sessionRules: ctx.sessionRules || new Set(), projectRules: ctx.projectRules || new Set() });
  if (chk.decision === 'deny') {
    recordCall(ctx, toolName, args, false, 'denied', Date.now() - t0);
    return { status: 'denied', reason: chk.reason, code: 'denied' };
  }
  if (chk.decision === 'ask' && !opts.preApproved) {
    const request = {
      id: 'appr-' + Date.now().toString(36) + '-' + Math.floor(Math.random() * 0xffff).toString(16),
      sessionId: ctx.sessionId, tool: toolName, pattern, at: new Date().toISOString(),
      summary: 'MCP : ' + server + '/' + tool,
      diff: null, args: cappedArgs(toolName, args), deploy: false,
    };
    return { status: 'need-approval', request };
  }
  const journal = (msg) => {
    if (ctx.log) { try { ctx.log.info('mcp', { session: ctx.sessionId, msg: String(msg).slice(0, 300) }, ctx.corr); } catch (_) {} }
  };
  let res = null;
  try {
    res = await mcpMod.callTool(ctx.home, server, tool, args, {}, journal);
  } catch (e) {
    const code = (e && e.code) || 'mcp_error';
    const reason = 'MCP ' + server + '/' + tool + ' : ' + String((e && e.message) || e).slice(0, 200);
    const call = recordCall(ctx, toolName, args, false, code, Date.now() - t0, reason);
    call.result = null;
    call.error = reason;
    return { status: 'error', reason, code, call };
  }
  const call = recordCall(ctx, toolName, args, !!res.ok, res.ok ? 'ok' : 'mcp_error', res.ms, 'MCP ' + server + '/' + tool + ' (' + res.ms + 'ms)');
  call.result = res.ok ? String(res.text || '').slice(0, 8000) : null;
  call.error = res.ok ? null : String(res.text || 'echec MCP.').slice(0, 500);
  if (!res.ok) return { status: 'error', reason: call.error, code: 'mcp_error', call };
  return { status: 'done', call };
}

// ---------------------------------------------------------------------------
// Pipeline: boundary -> P8 verdicts -> P25 deny -> permission -> checkpoint ->
// execute -> record. Returns:
// { status:'done', call } | { status:'need-approval', request } |
// { status:'denied', reason, code } | { status:'error', reason, code }.
// ---------------------------------------------------------------------------
// P59-A: platform tool dispatch. One line per call in the journal (time, tool,
// duration, result - never the payload), a recorded call for the UI, and the
// bounded/masked summary the model receives.
async function executePlatform(ctx, toolName, args, t0) {
  const t = t0 || Date.now();
  const res = await platformMod.run({
    root: ctx.root, home: ctx.home, ctxTokens: ctx.ctxTokens,
    backendUrl: ctx.backendUrl, backendToken: ctx.backendToken,
  }, toolName, args || {});
  const ms = Date.now() - t;
  const call = recordCall(ctx, toolName, args, !!res.ok, res.ok ? 'ok' : (res.code || 'error'), ms, res.summary || res.error);
  call.result = res.ok ? (res.data || null) : null;
  call.error = res.ok ? null : (res.error || 'echec.');
  // P59-12: exactly one journal line per tool call; the summary is already
  // masked and bounded by the bridge, so no raw secret can reach the journal.
  if (ctx.log) {
    try {
      const fields = { tool: toolName, ms, ok: !!res.ok, chars: res.ok ? (res.chars || 0) : 0, code: res.ok ? 'ok' : (res.code || 'error') };
      ctx.log[res.ok ? 'info' : 'warn']('platform ' + (res.ok ? 'ok' : 'fail'), fields, ctx.corr);
    } catch (_) {}
  }
  if (!res.ok) return { status: 'error', reason: res.error, code: res.code || 'error', call };
  return { status: 'done', call, data: res.data, summary: res.summary };
}


// ---------------------------------------------------------------------------
// E4-6 : CAPACITES DETERMINISTES DU PROJET
//
// Chacune DECIDE avec le moteur (projectOps) et execute par le chemin normal :
// approbation, journal, verdict, quotas E4-5, sandbox L1. Aucun de ces outils
// ne demande au modele quoi faire, ni ne pretend avoir fait ce qu'il n'a pas
// fait : sans manifeste, sans formateur ou sans cible, il le dit.
// ---------------------------------------------------------------------------

async function hRunTests(ctx, args, resolved) {
  const root = ctx.root;
  const det = projectOps.detecterTests(root);
  if (!det.ok) return { ok: false, code: 'no_command', error: 'tests : ' + det.raison };
  const t = args.timeoutMs ? parseInt(args.timeoutMs, 10) : 300000;
  const r = await hBash(ctx, { command: det.commande, timeoutMs: t, cwd: '.' }, { ok: true, abs: root });
  const sortie = String((r.data && (r.data.output || r.data.stdout)) || r.summary || '');
  const an = projectOps.analyserSortieTests(sortie);
  if (an.echoues) {
    projectOps.enregistrerDernierEchec(root, { commande: det.commande, cibles: an.cibles,
      echoues: an.echoues, passes: an.passes });
  }
  const resume = 'tests (' + det.origine + ') : ' + (r.ok ? 'OK' : 'ECHEC') +
    (an.passes !== null ? ', ' + an.passes + ' passe(s)' : '') +
    (an.echoues !== null ? ', ' + an.echoues + ' echec(s)' : '') +
    (an.cibles.length ? ' - cibles : ' + an.cibles.slice(0, 5).join(', ') : '') +
    ' [commande : ' + det.commande + ']';
  if (!r.ok) return { ok: false, code: r.code || 'tests_failed', error: resume,
    summary: resume, data: { commande: det.commande, origine: det.origine, analyse: an } };
  return { ok: true, summary: resume, data: { commande: det.commande, origine: det.origine, analyse: an } };
}

async function hRerunFailed(ctx, args, resolved) {
  const root = ctx.root;
  const c = projectOps.commandeRelanceEchec(root);
  if (!c.ok) {
    const d = c.dernier ? ' (dernier echec : ' + String(c.dernier.commande || '?').slice(0, 60) + ')' : '';
    return { ok: false, code: 'not_determinable', error: 'relance : ' + c.raison + d };
  }
  const r = await hBash(ctx, { command: c.commande, timeoutMs: args.timeoutMs ? parseInt(args.timeoutMs, 10) : 300000, cwd: '.' },
    { ok: true, abs: root });
  const sortie = String((r.data && (r.data.output || r.data.stdout)) || r.summary || '');
  const an = projectOps.analyserSortieTests(sortie);
  if (an.echoues) {
    projectOps.enregistrerDernierEchec(root, { commande: c.commande, cibles: an.cibles,
      echoues: an.echoues, passes: an.passes });
  } else if (r.ok) {
    projectOps.enregistrerDernierEchec(root, { commande: c.commande, cibles: [], echoues: 0,
      passes: an.passes, resolu: true });
  }
  const resume = 'relance du dernier echec : ' + (r.ok ? 'OK' : 'ECHEC') +
    ' (' + c.cibles.length + ' cible(s) : ' + c.cibles.slice(0, 4).join(', ') + ')';
  if (!r.ok) return { ok: false, code: r.code || 'tests_failed', error: resume, summary: resume,
    data: { commande: c.commande, cibles: c.cibles, analyse: an } };
  return { ok: true, summary: resume, data: { commande: c.commande, cibles: c.cibles,
    analyse: an, origine: c.origine } };
}

async function hFormatProject(ctx, args, resolved) {
  const root = ctx.root;
  const det = projectOps.detecterFormateur(root, { verifier: args.apply !== true });
  if (!det.ok) return { ok: false, code: 'no_formatter', error: 'formatage : ' + det.raison };
  const r = await hBash(ctx, { command: det.commande, timeoutMs: 180000, cwd: '.' }, { ok: true, abs: root });
  const resume = 'formatage (' + det.outil + ', ' + det.source + ') : ' +
    (r.ok ? 'OK' : 'echec') + ' - ' + det.commande;
  if (!r.ok) return { ok: false, code: r.code || 'format_failed', error: resume, summary: resume,
    data: { outil: det.outil, commande: det.commande } };
  return { ok: true, summary: resume, data: { outil: det.outil, source: det.source, commande: det.commande } };
}

async function hGitStatus(ctx, args, resolved) {
  return gitRun(ctx, 'status', args);
}
async function hGitDiff(ctx, args, resolved) {
  return gitRun(ctx, 'diff', args);
}
async function hGitBranch(ctx, args, resolved) {
  return gitRun(ctx, 'branch', args);
}
async function hGitCommit(ctx, args, resolved) {
  return gitRun(ctx, 'commit', args);
}

async function gitRun(ctx, sous, args) {
  const root = ctx.root;
  const c = projectOps.commandeGit(root, sous, args || {});
  if (!c.ok) {
    return { ok: false, code: c.ambigu ? 'ambiguous' : 'no_git',
      error: 'git ' + sous + ' : ' + c.raison };
  }
  const r = await hBash(ctx, { command: c.commande, timeoutMs: 60000, cwd: '.' }, { ok: true, abs: root });
  const sortie = String((r.data && (r.data.output || r.data.stdout)) || r.summary || '').slice(0, 4000);
  const resume = 'git ' + sous + ' : ' + (r.ok ? 'OK' : 'echec') + ' - ' + c.commande;
  if (!r.ok) return { ok: false, code: r.code || 'git_failed', error: resume + '\n' + sortie.slice(0, 800),
    summary: resume, data: { commande: c.commande, sortie: sortie } };
  return { ok: true, summary: resume, data: { commande: c.commande, sortie: sortie,
    lecture: c.lecture !== false } };
}

async function hSearchReplace(ctx, args, resolved) {
  const root = ctx.root;
  const a = args || {};
  if (a.apply !== true) {
    const ap = projectOps.apercuRemplacer(root, a);
    if (!ap.ok) return { ok: false, code: ap.ambigu ? 'ambiguous' : 'bad_args',
      error: 'chercher-remplacer : ' + ap.raison };
    const lignes = ['apercu : ' + ap.total + ' occurrence(s) de "' + ap.motif + '" dans ' +
      ap.fichiers.length + ' fichier(s) sur ' + ap.examines + ' examine(s)' +
      (ap.tronque ? ' (liste tronquee)' : '') + ' - AUCUNE ECRITURE.'];
    for (const f of ap.fichiers.slice(0, 20)) lignes.push('  ' + f.chemin + ' (' + f.occurrences + ') : ' + f.extrait.slice(0, 100));
    return { ok: true, summary: lignes[0], data: { apercu: ap, ecrit: false }, output: lignes.join('\n') };
  }
  const r = projectOps.appliquerRemplacer(root, a);
  if (!r.ok) return { ok: false, code: r.code === 'quota' ? 'quota' : 'replace_failed',
    error: 'chercher-remplacer : ' + r.raison, data: r, aborted: r.code === 'quota' };
  return { ok: true, summary: 'remplacement applique : ' + r.modifies.length + ' fichier(s), ' +
    r.total + ' occurrence(s), transaction validee', data: r,
    modified: r.modifies.slice(), created: [] };
}

async function hRenameSymbol(ctx, args, resolved) {
  const root = ctx.root;
  const a = args || {};
  if (a.apply !== true) {
    const ap = symbolIndex.apercuRenommage(root, a);
    if (!ap.ok) return { ok: false, code: ap.ambigu ? 'ambiguous' : 'rename_refused',
      error: 'renommage : ' + ap.raison, data: ap };
    const lignes = ['apercu du renommage "' + ap.de + '" -> "' + ap.vers + '" : ' + ap.total +
      ' occurrence(s) dans ' + ap.fichiers.length + ' fichier(s) sur ' + ap.examines +
      ' examine(s) - AUCUNE ECRITURE.'];
    for (const f of ap.fichiers.slice(0, 20)) {
      lignes.push('  ' + f.chemin + ' (' + f.occurrences + ')');
      for (const l of f.lignes.slice(0, 3)) lignes.push('    l.' + l.ligne + ' : ' + l.extrait);
    }
    if (ap.declarations.length) {
      lignes.push('  declarations : ' + ap.declarations.map((d) => d.fichier + ':' + d.ligne).join(', '));
    }
    return { ok: true, summary: lignes[0], output: lignes.join('\n'),
      data: { apercu: ap, ecrites: false } };
  }
  const r = symbolIndex.appliquerRenommage(root, a);
  if (!r.ok) return { ok: false, code: 'rename_failed', error: 'renommage : ' + r.raison, data: r };
  return { ok: true, summary: 'renommage "' + r.de + '" -> "' + r.vers + '" applique : ' +
    r.modifies.length + ' fichier(s), ' + r.occurrences + ' occurrence(s), transaction validee',
    data: r, modified: r.modifies.slice(), created: [] };
}

async function hDepAdd(ctx, args, resolved) {
  return depRun(ctx, 'add', args);
}
async function hDepRemove(ctx, args, resolved) {
  return depRun(ctx, 'remove', args);
}

async function depRun(ctx, action, args) {
  const r = projectOps.dependance(ctx.root, action, args || {});
  if (!r.ok) {
    return { ok: false, code: r.code === 'quota' ? 'quota' : (r.ambigu ? 'ambiguous' : 'dep_failed'),
      error: 'dependance (' + action + ') : ' + r.raison, aborted: r.code === 'quota' };
  }
  return { ok: true, summary: (action === 'add' ? 'dependance ajoutee' : 'dependance retiree') +
    ' dans ' + r.manifeste + ' : ' + r.paquet + ' (aucune installation, aucun reseau)',
    data: r, modified: [r.manifeste], created: [] };
}

// R4-2a : compteur d'echecs par tour et par cible. Au 2e echec sur la meme
// cible, les appels suivants sur cette cible sont refuses sans execution.
const ECHECS_TOUR = new Map();
// Seuls les outils qui visent une CIBLE (fichier, dossier, commande) comptent :
// \"done\" ou un outil sans cible ne sont jamais bloques par ce compteur.
function cleEchec(ctx, toolName, args) {
  const cible = String((args && (args.file || args.dir || args.path || args.cwd)) || '').slice(0, 200);
  if (!cible || !ctx || !ctx.corr) return null;
  // \"Le meme appel\" : outil + cible + arguments identiques. Une AUTRE tentative
  // sur la meme cible (autre texte a remplacer) reste permise.
  const sortie = {};
  for (const k of Object.keys(args || {}).sort()) sortie[k] = String(args[k]).slice(0, 2000);
  return String(ctx.corr) + '|' + toolName + '|' + JSON.stringify(sortie);
}
async function executeTool(ctx, toolName, args, opts) {
  const cle = cleEchec(ctx, toolName, args);
  const nEchecs = cle ? (ECHECS_TOUR.get(cle) || 0) : 0;
  if (cle && nEchecs >= 2) {
    const cible = String((args && (args.file || args.dir || args.path || args.cwd)) || toolName);
    const reason = 'arret : ' + toolName + ' sur \'' + cible + '\' a echoue 2 fois de suite. Je n insiste pas sur cette cible pour ce travail : ' +
      'lisez le fichier, ou indiquez la cible exacte.';
    recordCall(ctx, toolName, args, false, 'repeated_fail', 0, reason);
    return { status: 'error', reason, code: 'repeated_fail' };
  }
  const out = await executeToolInner(ctx, toolName, args, opts);
  if (cle && out && out.status === 'error' && out.code !== 'repeated_fail') {
    ECHECS_TOUR.set(cle, nEchecs + 1);
    if (ECHECS_TOUR.size > 500) { const premier = ECHECS_TOUR.keys().next().value; ECHECS_TOUR.delete(premier); }
  }
  return out;
}

async function executeToolInner(ctx, toolName, args, opts) {
  opts = opts || {};
  args = args && typeof args === 'object' ? args : {};
  // Suppression d'un dossier : le modele dit souvent dir/path au lieu de file.
  // Meme cible, meme controle (confinement, approbation, verification disque).
  if (toolName === 'delete' && (args.file === undefined || args.file === '') && (args.dir || args.path)) {
    args = Object.assign({}, args, { file: args.dir || args.path });
  }
  const t0 = Date.now();
  // P26-e: MCP tools (mcp__server__tool) take a dedicated path: admin
  // allowlist first, then the standard permission system, then the call.
  if (typeof toolName === 'string' && toolName.indexOf('mcp__') === 0) {
    return executeMcpTool(ctx, toolName, args, opts, t0);
  }
  // E4-5 : a l'arret de la session, tout l'arbre doit tomber : les tueurs
  // enregistres par ce contexte (bash, exec_start) sont appeles.
  if (ctx && !ctx._quotaHook && Array.isArray(ctx.sessionKill)) {
    ctx._quotaHook = true;
    quotas.abonnerArret(() => {
      for (const k of ctx.sessionKill) { try { k(); } catch (_) {} }
    });
  }
  // E4-5 : session deja arretee par un quota -> plus aucun outil ne s'execute.
  const qGlob = quotas.verifier();
  if (!qGlob.ok) {
    recordCall(ctx, toolName, args, false, 'quota', Date.now() - t0, qGlob.error);
    return { status: 'error', reason: qGlob.error, code: 'quota', aborted: true,
      motif: qGlob.motif, valeurAtteinte: qGlob.valeurAtteinte, limite: qGlob.limite };
  }
  const def = TOOLS[toolName];
  if (!def) return { status: 'error', reason: 'outil inconnu : ' + String(toolName).slice(0, 40), code: 'unknown_tool' };
  // P59-A: platform tools do not need a project root (licence, runtime, logs
  // and doctor work on the machine itself). They are dispatched here, before
  // the boundary/approval pipeline, because they never touch a project path:
  // devops_generate only RETURNS content, the write stays approval-gated.
  if (def.platform) return executePlatform(ctx, toolName, args, t0);
  // R1 : pas de projet ouvert -> refus nomme, jamais un message technique.
  if (!ctx.root) {
    const msgOuvrir = (() => { try { return require('./boundary').MSG_OUVRIR; } catch (_) { return 'Aucun projet ouvert : ouvrez un dossier de projet (Fichier > Ouvrir un dossier), puis relancez.'; } })();
    return { status: 'denied', reason: msgOuvrir + ' Rien n a ete modifie.', code: 'no_project' };
  }

  // P26-a: plan mode refuses mutating tools (clear refusal, no poisoning).
  if (ctx.mode === 'plan' && PLAN_REFUSED.indexOf(toolName) !== -1) {
    const reason = refusOutil(toolName, 'session en mode PLAN (proposition seulement, lecture seule). Basculez en mode BUILD pour modifier.');
    recordCall(ctx, toolName, args, false, 'plan_mode', Date.now() - t0, reason);
    if (ctx.log) { try { ctx.log.info('tool plan-refused', { session: ctx.sessionId, tool: toolName }, ctx.corr); } catch (_) {} }
    return { status: 'denied', reason, code: 'plan_mode' };
  }

  // 1a. P53-1: tool pre-check for shell commands, BEFORE any approval prompt:
  // a missing binary is refused at once with an install action, so the user is
  // never asked to authorise "flutter test" on a machine without flutter.
  if ((toolName === 'bash' || toolName === 'exec_start') && typeof args.command === 'string') {
    const want = prereq.toolOf(args.command);
    if (want) {
      const lang = ctx && ctx.lang === 'en' ? 'en' : 'fr';
      const pre = await prereq.checkCommand(args.command, { lang });
      if (!pre.ok) {
        const reason = msgs.t(lang).missingTool(pre.tool, pre.action && pre.action.hint);
        const call = recordCall(ctx, toolName, args, false, 'tool_missing', Date.now() - t0, reason);
        call.error = reason;
        if (ctx.log) { try { ctx.log.warn('tool absent', { tool: toolName, missing: pre.tool, action: pre.action && pre.action.kind }, ctx.corr); } catch (_) {} }
        return { status: 'error', reason, code: 'tool_missing', call, data: { tool: pre.tool, action: pre.action } };
      }
    }
  }

  // 1. Boundary resolution for path-bearing tools.
  let resolved = { ok: true, abs: ctx.root, rel: '', flavor: 'posix' };
  if (def.pathArg) {
    const raw = args[def.pathArg] === undefined || args[def.pathArg] === null || args[def.pathArg] === '' ? def.defDir : args[def.pathArg];
    if (raw === null || raw === undefined) return { status: 'error', reason: toolName + ': chemin requis (' + def.pathArg + ').', code: 'bad_args' };
    // R4-6 : un chemin relatif se resout dans le dossier de travail ; la racine reste la limite.
    resolved = resolveInRoot(ctx.root, require('./workdir').ancrer(ctx.workDir, raw));
    if (!resolved.ok) {
      recordCall(ctx, toolName, args, false, resolved.code, Date.now() - t0);
      // R1 : la raison porte deja le refus en francais (nomme la cible, dit que
      // rien n a ete modifie). On ne colle pas un nom d outil anglais devant.
      return { status: 'denied', reason: refusOutil(toolName, resolved.reason), code: resolved.code };
    }
  }

  // R23-3 : correction d audit -> jamais de modification d un fichier d exemple.

  if (resolved && resolved.ok && ['write', 'edit', 'patch', 'append'].indexOf(toolName) !== -1) {

    const refusEx = refusFichierExemple(ctx, toolName, resolved.rel);

    if (refusEx) {

      const callEx = recordCall(ctx, toolName, args, false, 'template_file', Date.now() - t0, refusEx);

      callEx.error = refusEx;

      if (ctx.log) { try { ctx.log.info('fichier d exemple preserve', { session: ctx.sessionId, tool: toolName, rel: resolved.rel }, ctx.corr); } catch (_) {} }

      return { status: 'denied', reason: refusEx, code: 'template_file', call: callEx };

    }

  }


  // R4-2c : dossier technique non nomme par l'utilisateur -> refus clair.
  // (Politique de TOUR : seulement quand un message courant existe.)
  if (def.pathArg && resolved.ok && resolved.rel && typeof ctx.userText === 'string') {
    const exclu = dossierExclu(resolved.rel, ctx.userText);
    if (exclu) {
      const reason = refusOutil(toolName, exclu.raison);
      recordCall(ctx, toolName, args, false, 'excluded_dir', Date.now() - t0, reason);
      return { status: 'denied', reason, code: 'excluded_dir' };
    }
  }

  // 2. Create-only gate (P52): `write` creates, never overwrites (use
  // edit/append on existing files). Runs BEFORE permissions: even an
  // allow rule cannot bypass it.
  if (toolName === 'write' && resolved.ok) {
    let exists = false;
    try { exists = fs.statSync(resolved.abs).isFile(); } catch (_) { exists = false; }
    if (exists) {
      const reason = 'write cree uniquement : ' + resolved.rel + ' existe deja. Utilise edit (remplacer un bloc exact) ou append (ajouter a la fin).';
      const call = recordCall(ctx, toolName, args, false, 'exists', Date.now() - t0, reason);
      call.error = reason;
      return { status: 'error', reason, code: 'exists', call };
    }
  }

  // 3. P8 verdicts (when the module is present).
  const mod = p8();
  let p8verdict = null;
  try {
    if (mod) {
      if (toolName === 'bash') p8verdict = mod.evaluateBash(args.command, { projectRoot: ctx.root });
      else if (toolName === 'write' || toolName === 'edit' || toolName === 'patch' || toolName === 'append') {
        const ps = toolName === 'patch' ? [] : [resolved.abs];
        p8verdict = mod.evaluateEdit(ps, { projectRoot: ctx.root });
      }
    }
  } catch (_) { p8verdict = null; }

  // 4. P25 default deny list (shell).
  let denyHit = null;
  if (toolName === 'bash') denyHit = perm.matchDenyList(args.command);

  // 5. Permission.
  // P57-6: un appel MCP s'approuve sur "serveur/outil" (demande lisible dans
  // le panneau), pas sur un motif generique.
  const pattern = toolName === 'mcp_call'
    ? { kind: 'mcptool', text: (String(args.serveur || args.server || '?') + '/' + String(args.outil || args.tool || '?')).slice(0, 300) }
    : perm.patternOf(toolName, args, resolved);
  const sessionRules = ctx.sessionRules || new Set();
  const projectRules = ctx.projectRules || new Set();
  const chk = perm.check({ tool: toolName, pattern, p8verdict, denyList: denyHit, sessionRules, projectRules });
  // P61-7: une cible dangereuse ignore les regles memorisees et redemande.
  const danger = dangerousTarget(ctx, toolName, resolved);
  if (danger && chk.decision === 'allow') {
    chk.decision = 'ask';
    chk.reason = danger.warning;
    chk.rule = 'danger';
  }
  if (chk.decision === 'deny') {
    recordCall(ctx, toolName, args, false, 'denied', Date.now() - t0);
    return { status: 'denied', reason: chk.reason, code: 'denied' };
  }
  // P26-f: deploys are gated twice. The network policy must allow them at
  // all; when it does, the operator is STILL asked every time (a stored
  // session/project rule never auto-allows a deploy).
  let isDeploy = false;
  if (toolName === 'bash') {
    isDeploy = verifyMod.detectDeploy(args.command);
    if (isDeploy && !verifyMod.deployAllowed(ctx.home)) {
      const reason = 'deploiement refuse par la politique reseau : ' + String(args.command || '').slice(0, 160);
      recordCall(ctx, toolName, args, false, 'deploy_policy', Date.now() - t0, reason);
      if (ctx.log) { try { ctx.log.info('tool deploy-denied', { session: ctx.sessionId }, ctx.corr); } catch (_) {} }
      return { status: 'denied', reason, code: 'deploy_policy' };
    }
  }
  if ((chk.decision === 'ask' || isDeploy) && !opts.preApproved) {
    const request = {
      id: 'appr-' + Date.now().toString(36) + '-' + Math.floor(Math.random() * 0xffff).toString(16),
      sessionId: ctx.sessionId, tool: toolName, pattern, at: new Date().toISOString(),
      summary: (isDeploy ? '[DEPLOIEMENT] ' : '') + toolName + ' : ' + (pattern.text || '?').slice(0, 160),
      diff: null, args: cappedArgs(toolName, args),
      deploy: isDeploy === true,
      danger: danger ? danger.kind : undefined,
      warning: danger ? danger.warning : undefined,
    };
    // Overwrite diff preview: show it BEFORE the operator decides (P25-c).
    if ((toolName === 'write' || toolName === 'edit') && resolved.ok) {
      try {
        const oldText = fs.readFileSync(resolved.abs, 'utf8');
        const preview = toolName === 'write' ? String(args.content || '') : previewEdit(oldText, args.old, args.new);
        if (preview !== null) request.diff = diffLines(oldText, preview).slice(0, 20000);
      } catch (_) { request.diff = toolName === 'write' ? '(nouveau fichier)' : null; }
    }
    if (toolName === 'patch' && typeof args.patch === 'string') request.diff = args.patch.slice(0, 20000);
    // P49-5: delete/rename previews: the operator sees WHAT disappears.
    if (toolName === 'delete' && resolved.ok) {
      try {
        const head = fs.readFileSync(resolved.abs, 'utf8').split('\n').slice(0, 40).join('\n');
        request.diff = ('(suppression de ' + (resolved.rel || '?') + ')\n' + head).slice(0, 20000);
      } catch (_) { request.diff = '(suppression de ' + (resolved.rel || '?') + ')'; }
    }
    if (toolName === 'rename') {
      request.diff = '(renomme ' + String(args.from || '?').slice(0, 200) + ' -> ' + String(args.to || '?').slice(0, 200) + ')';
    }
    if (toolName === 'append' && resolved.ok) {
      request.diff = ('(ajout : +' + String((args.content || '').length) + ' octets a la fin de ' + (resolved.rel || '?') + ')\n' + String(args.content || '')).slice(0, 20000);
    }
    if (toolName === 'mkdir') {
      request.diff = '(creation du dossier ' + String(args.dir || '?').slice(0, 200) + ')';
    }
    // E4-8 : pour un appel MCP, la demande dit AVANT execution ce qui est
    // annulable et ce qui ne l est pas (aucune supposition : le moteur classe).
    if (toolName === 'mcp_call') {
      try {
        const clas = mcpSafety.classer({
          server: args.serveur || args.server, tool: args.outil || args.tool,
          args: args.arguments || args.args || {}, root: ctx.root,
          annotations: annotationsDe(ctx, args.serveur || args.server, args.outil || args.tool),
        });
        const ann = mcpSafety.annonce(clas);
        request.summary = request.summary + ' - ' + ann.titre;
        request.portee = clas.portee;
        request.annulable = clas.annulable;
        request.nonAnnulable = ann.nonAnnulable;
        request.horsProjet = clas.horsProjet;
        request.annulation = ann;
      } catch (_) { /* la demande reste valable sans le detail */ }
    }
    if (toolName === 'bash') request.l2 = l2status();
    return { status: 'need-approval', request };
  }

  // 6. Checkpoint before the first mutating execution of the series.
  if (def.mutating && ctx.run && !ctx.run.checkpointed && typeof ctx.checkpoint === 'function') {
    try { await ctx.checkpoint(); } catch (e) {
      return { status: 'error', reason: 'instantane impossible : ' + String((e && e.message) || e).slice(0, 150), code: 'checkpoint' };
    }
  }

  // 7. P65-D11: garde de syntaxe. On retient l'etat AVANT (contenu ou absence)
  // des fichiers ecrits par write/edit/append/patch : si la verification de
  // syntaxe echoue apres l'ecriture, le fichier est REMIS dans son etat
  // precedent et l'erreur reelle (tronquee) repart vers le modele. Sans cela,
  // un petit modele laissait un fichier casse sur le disque et le tour se
  // declarait termine.
  const SYNTAX_TOOLS = ['write', 'edit', 'append', 'patch'];
  const guardOn = SYNTAX_TOOLS.indexOf(toolName) !== -1 && resolved && resolved.ok
    && typeof resolved.abs === 'string' && resolved.rel;
  let priorState = null;
  if (guardOn) {
    try {
      const st = fs.statSync(resolved.abs);
      if (st.isFile() && st.size <= 512 * 1024) priorState = { exists: true, text: fs.readFileSync(resolved.abs, 'utf8') };
      else priorState = { exists: st.isFile(), text: null };
    } catch (_) { priorState = { exists: false, text: null }; }
  }

  // 8. Execute.
  let res = null;
  // P57-6: le handler a besoin de savoir si l'operateur a deja approuve (un
  // appel MCP ne redemande pas). Le contexte est restaure juste apres.
  const prevPre = ctx.preApproved;
  ctx.preApproved = opts.preApproved === true;
  try { res = await def.handler(ctx, args, resolved); }
  catch (e) { res = { ok: false, code: 'exception', error: toolName + ': ' + String((e && e.message) || e).slice(0, 200) }; }
  finally { ctx.preApproved = prevPre; }
  // P65-D11 (suite): controle de syntaxe + retour arriere automatique.
  if (res && res.ok && guardOn) {
    let v = null;
    try { v = stepcheck.verifyFile(ctx.root, resolved.rel); } catch (_) { v = null; }
    if (v && v.exists && v.ok === false && !v.partial) {
      let restored = 'fichier precedent restaure';
      try {
        if (priorState && priorState.exists && priorState.text !== null) fs.writeFileSync(resolved.abs, priorState.text, 'utf8');
        else if (!priorState || !priorState.exists) fs.rmSync(resolved.abs, { force: true });
        else restored = 'contenu precedent non relisible : fichier laisse tel quel';
      } catch (e) { restored = 'restauration impossible : ' + String((e && e.message) || e).slice(0, 120); }
      const detail = String(v.detail || '').slice(0, 300);
      if (ctx.log) { try { ctx.log.warn('syntaxe invalide, ecriture annulee', { session: ctx.sessionId, tool: toolName, file: resolved.rel, detail, rollback: restored }, ctx.corr); } catch (_) {} }
      res = { ok: false, code: 'syntax_invalid',
        error: toolName + ' ANNULE : ' + resolved.rel + ' ne passe pas la verification de syntaxe (' +
          detail + '). ' + restored + '. Corrige le contenu et reessaie.',
        data: { file: resolved.rel, detail, rollback: restored } };
    } else if (v && v.exists && v.partial) {
      if (ctx.log) { try { ctx.log.info('syntaxe non verifiable', { session: ctx.sessionId, file: resolved.rel, detail: String(v.detail || '').slice(0, 120) }, ctx.corr); } catch (_) {} }
    }
  }
  const ms = Date.now() - t0;
  if (res.markRead) markReadFiles(ctx, res.markRead);
  if (res.created && ctx.run) { for (const c of res.created) { if (ctx.run.created.indexOf(c) === -1) ctx.run.created.push(c); } }
  const call = recordCall(ctx, toolName, args, !!res.ok, res.ok ? 'ok' : (res.code || 'error'), ms, res.summary || res.error);
  call.result = res.ok ? (res.data || null) : null;
  call.error = res.ok ? null : (res.error || 'echec.');
  call.diff = res.diff || null;
  if (ctx.log) {
    try {
      // P39-b: failures journal the full error text (incl. enriched hints).
      const fields = { tool: toolName, target: pattern.text.slice(0, 120), code: call.code, ms, rule: (chk.rule || 'none') + (opts.preApproved ? '+approved' : '') };
      if (!res.ok && res.error) fields.error = String(res.error);
      ctx.log[res.ok ? 'info' : 'warn']('tool ' + (res.ok ? 'ok' : 'fail'), fields, ctx.corr);
    } catch (_) {}
  }
  if (!res.ok) return { status: 'error', reason: res.error, code: res.code || 'error', call };
  return { status: 'done', call };
}

function recordCall(ctx, toolName, args, ok, code, ms, summary) {
  const call = { tool: toolName, target: toolTarget(toolName, args), ok: !!ok, code, ms, at: new Date().toISOString(), summary: String(summary || '').slice(0, 300) };
  if (ctx.run) ctx.run.calls.push(call);
  return call;
}

function toolTarget(toolName, args) {
  args = args || {};
  // P57-7: un appel d'extension s'affiche "serveur : outil" (ligne repliee).
  if (toolName === 'mcp_call') return String(args.serveur || args.server || '?') + ' : ' + String(args.outil || args.tool || '?').slice(0, 120);
  if (toolName === 'skill_load' || toolName === 'skill') return String(args.name || '?').slice(0, 120);
  if (toolName === 'extensions_describe') return String(args.name || '?').slice(0, 120);
  if (toolName === 'extensions_list') return String(args.kind || 'tout');
  if (toolName === 'task') return String(args.agent || '?') + ' : ' + String(args.consigne || args.task || '').slice(0, 80);
  if (toolName === 'rename' && (args.from || args.to)) return String(args.from || '') + ' -> ' + String(args.to || '').slice(0, 200);
  const v = args.file || args.from || args.dir || args.path || args.cwd || args.pattern || args.command || args.op || args.scope || args.text || '';
  return String(v).slice(0, 200);
}

function cappedArgs(toolName, args) {
  const out = {};
  for (const k of Object.keys(args || {})) {
    const v = args[k];
    out[k] = typeof v === 'string' ? v.slice(0, 4000) : v;
  }
  if ((toolName === 'write') && typeof out.content === 'string' && args.content.length > 4000) out.contentTruncated = true;
  if ((toolName === 'patch') && typeof out.patch === 'string' && args.patch.length > 4000) out.patchTruncated = true;
  return out;
}

function previewEdit(oldText, oldStr, newStr) {
  if (typeof oldStr !== 'string' || !oldStr || typeof newStr !== 'string') return null;
  const parts = String(oldText).split(oldStr);
  if (parts.length - 1 !== 1) return null;
  return parts.join(newStr);
}

// Snapshot before the first mutating execution of a series (P25-d). The run
// sidecar (<name>.run.json) records creations for honest undo.
async function ensureSeriesCheckpoint(ctx) {
  if (!ctx.run || ctx.run.checkpointed) return ctx.run ? ctx.run.checkpointName : null;
  const snap = ckpt.snapshotProject(ctx.root, {});
  // Sequence-prefixed name: listing order == creation order (same-ms safe).
  let seq = 0;
  try { seq = ckpt.listSnapshots(ctx.home, ctx.sessionId).filter((n) => n.slice(-4) !== '.run').length; } catch (_) { seq = 0; }
  const name = String(seq).padStart(6, '0') + '-c' + Date.now().toString(36) + Math.floor(Math.random() * 0xffff).toString(16);
  ckpt.saveSnapshot(ctx.home, ctx.sessionId, name, snap);
  ctx.run.checkpointed = true;
  ctx.run.checkpointName = name;
  ctx.run.snapshot = snap;
  if (ctx.log) {
    try { ctx.log.info('checkpoint', { session: ctx.sessionId, name, files: Object.keys(snap.files).length, truncated: snap.truncated }, ctx.corr); } catch (_) {}
  }
  return name;
}

function saveRunSidecar(ctx) {
  if (!ctx.run || !ctx.run.checkpointName) return;
  try {
    ckpt.saveSnapshot(ctx.home, ctx.sessionId, ctx.run.checkpointName + '.run', {
      at: new Date().toISOString(), turn: ctx.run.id, created: ctx.run.created.slice(),
      calls: ctx.run.calls.map((c) => ({ tool: c.tool, target: c.target, ok: c.ok, code: c.code })),
    });
  } catch (_) {}
}

module.exports = {
  TOOLS,
  toolNames,
  toOpenAISchema,
  executeTool,
  executePlatform,
  platformToolNames,
  isControlCommand,
  controlTimeout,
  CONTROL_DEFAULT_TIMEOUT,
  ensureSeriesCheckpoint,
  saveRunSidecar,
  diffLines,
  parsePatch,
  applyHunks,
  globToRegExp,
  p8Available,
  l2status,
  setSpawnFn,
  filterEnvFallback,
  MAX_READ_BYTES,
  MAX_BASH_BYTES,
  BASH_DEFAULT_TIMEOUT,
  BASH_MAX_TIMEOUT,
};
