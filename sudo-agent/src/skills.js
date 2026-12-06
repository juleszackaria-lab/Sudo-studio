// Sudo Agent skills (P50-2). SKILL.md packs (global + project) with
// preview-before-activate import from local dirs or git. A skill is a
// directory holding SKILL.md (optional YAML-ish front-matter: name,
// version, description) plus helper files. Only ACTIVE skills are injected
// into the agent prompt, and injection is capped. Import is two-step:
// previewImport() stages a copy and reports metadata WITHOUT installing;
// activateStaged() installs + activates. Stdlib only, ASCII only.
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const childProcess = require('child_process');

const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const STAGE_RE = /^[0-9a-f]{16}$/;
const MAX_SKILL_FILE = 64 * 1024;      // SKILL.md hard cap
const MAX_IMPORT_FILES = 200;          // import tree cap
const MAX_IMPORT_BYTES = 2 * 1024 * 1024;
const MAX_INJECT_PER_SKILL = 8000;     // prompt chars per skill
const MAX_INJECT_TOTAL = 24000;        // prompt chars total
const STAGE_TTL_MS = 24 * 3600 * 1000; // prune staging older than this

function agentDir(home) {
  const h = home || process.env.SUDO_STUDIO_HOME || (function () { try { return os.homedir(); } catch (_) { return process.cwd(); } })();
  return require('./stateDir').agentHome({ home: String(h) }); // P63-D
}
function globalDir(home) { return path.join(agentDir(home), 'skills'); }
function stagingDir(home) { return path.join(agentDir(home), 'skills_staging'); }
// P63-D: les skills projet vivent hors du projet, dans le workspace dont la
// racine derive du MEME dossier agent que `home` (aucune divergence de chemin).
function projectDir(root, home) {
  const sd = require('./stateDir');
  return path.join(sd.paths(root, { agentHome: agentDir(home) }).root, 'skills');
}
function stateFile(home) { return path.join(agentDir(home), 'skills.json'); }

function validName(n) { return typeof n === 'string' && NAME_RE.test(n); }

function loadState(home) {
  try {
    const d = JSON.parse(fs.readFileSync(stateFile(home), 'utf8'));
    if (d && typeof d.active === 'object' && d.active) return { active: d.active };
  } catch (_) {}
  return { active: {} };
}
function saveState(home, state) {
  fs.mkdirSync(agentDir(home), { recursive: true });
  fs.writeFileSync(stateFile(home), JSON.stringify(state, null, 2) + '\n', 'utf8');
}
function stateKey(scope, name) { return scope + ':' + name; }

// Minimal front-matter: lines "key: value" between --- markers.
function parseSkillMd(text) {
  const out = { name: '', version: '', description: '', body: String(text || '') };
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(out.body);
  if (m) {
    out.body = out.body.slice(m[0].length);
    for (const line of m[1].split('\n')) {
      const kv = /^([A-Za-z0-9_-]+)\s*:\s*(.*)$/.exec(line.trim());
      if (!kv) continue;
      const k = kv[1].toLowerCase();
      const v = kv[2].trim().slice(0, 500);
      if (k === 'name') out.name = v;
      else if (k === 'version') out.version = v;
      else if (k === 'description') out.description = v;
    }
  }
  if (!out.description) {
    const h = /^#\s+(.+)$/m.exec(out.body);
    if (h) out.description = h[1].trim().slice(0, 200);
  }
  return out;
}

function readSkillFile(skillPath) {
  const p = path.join(skillPath, 'SKILL.md');
  let st = null;
  try { st = fs.statSync(p); } catch (_) { return { ok: false, code: 'no_skill_md', error: 'SKILL.md introuvable.' }; }
  if (!st.isFile() || st.size > MAX_SKILL_FILE) return { ok: false, code: 'skill_md_too_big', error: 'SKILL.md trop volumineux (>64 Ko).' };
  let text = '';
  try { text = fs.readFileSync(p, 'utf8'); } catch (_) { return { ok: false, code: 'no_skill_md', error: 'SKILL.md illisible.' }; }
  return { ok: true, text };
}

function skillMeta(dirName, text) {
  const parsed = parseSkillMd(text);
  const name = parsed.name || dirName;
  if (!validName(name)) return { ok: false, code: 'bad_skill_name', error: 'nom de skill invalide: ' + String(name).slice(0, 80) };
  return { ok: true, meta: { name, version: parsed.version || '', description: parsed.description || '', body: parsed.body } };
}

function scopeDir(home, projectRoot, scope) {
  if (scope === 'global') return globalDir(home);
  if (scope === 'project') {
    if (!projectRoot || typeof projectRoot !== 'string') return null;
    return projectDir(projectRoot, home);
  }
  return null;
}

function listSkills(home, projectRoot) {
  const state = loadState(home);
  const out = [];
  const scopes = [['global', globalDir(home)]];
  if (projectRoot && typeof projectRoot === 'string') scopes.push(['project', projectDir(projectRoot, home)]);
  for (const [scope, dir] of scopes) {
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { continue; }
    for (const e of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
      if (!e.isDirectory() || !validName(e.name)) continue;
      const rf = readSkillFile(path.join(dir, e.name));
      if (!rf.ok) { out.push({ scope, name: e.name, broken: rf.code, active: false }); continue; }
      const sm = skillMeta(e.name, rf.text);
      if (!sm.ok) { out.push({ scope, name: e.name, broken: sm.code, active: false }); continue; }
      out.push({ scope, name: sm.meta.name, version: sm.meta.version, description: sm.meta.description,
        active: state.active[stateKey(scope, sm.meta.name)] === true });
    }
  }
  return out;
}

function setActive(home, projectRoot, scope, name, on) {
  if (scope !== 'global' && scope !== 'project') return { ok: false, error: 'scope invalide (global|project).' };
  if (!validName(name)) return { ok: false, error: 'nom de skill invalide.' };
  const dir = scopeDir(home, projectRoot, scope);
  if (!dir) return { ok: false, error: 'racine projet requise pour le scope project.' };
  const found = listSkills(home, projectRoot).some((s) => s.scope === scope && s.name === name && !s.broken);
  if (!found) return { ok: false, error: 'skill introuvable ou invalide: ' + scope + '/' + name };
  const state = loadState(home);
  if (on) state.active[stateKey(scope, name)] = true;
  else delete state.active[stateKey(scope, name)];
  saveState(home, state);
  return { ok: true, active: !!on };
}

// P54-2: ONLY the descriptions enter the context. The full instructions are
// loaded on demand (invocation by name through the `skill` tool), so small
// local models are not saturated by skills they are not using right now.
// Text injected in the agent system prompt. Never throws: failures are
// reported in `skipped`.
function activeSkillsText(home, projectRoot) {
  const used = [];
  const skipped = [];
  let total = 0;
  const parts = [];
  let skills = [];
  try { skills = listSkills(home, projectRoot); } catch (_) { skills = []; }
  for (const s of skills) {
    if (!s.active || s.broken) continue;
    const line = '- ' + s.name + ' (' + s.scope + ') : ' + (s.description || 'sans description');
    if (total + line.length > MAX_INJECT_TOTAL) { skipped.push({ name: s.scope + '/' + s.name, error: 'budget_depasse' }); continue; }
    total += line.length;
    used.push(s.scope + '/' + s.name);
    parts.push(line.slice(0, MAX_INJECT_PER_SKILL));
  }
  if (!parts.length) return { text: '', used, skipped };
  const head = 'Skills disponibles (description seule : charge les instructions completes avec ' +
    'skill({"name": "<nom>"}) avant de les appliquer) :';
  return { text: head + '\n' + parts.join('\n'), used, skipped };
}

// ---------------------------------------------------------------------------
// E3-2 : SKILLS A LA DEMANDE, BORNES PAR LA FENETRE.
//
// 1. Le contexte ne recoit que NOM + UNE LIGNE (activeSkillsText ci-dessus).
// 2. Le texte complet n'est charge que pour la tache ou le skill est choisi :
//    - par l'utilisateur ("@revue-cahier" ou skill_load),
//    - ou par CORRESPONDANCE du moteur (matchSkill ci-dessous).
// 3. Un skill ne prend JAMAIS plus de 25 % de la fenetre reelle : le budget en
//    caracteres est calcule depuis la fenetre en jetons (4 caracteres/jeton,
//    estimation prudente) et non depuis une constante.
// ---------------------------------------------------------------------------
function budgetSkill(fenetreJetons) {
  const jetons = Number(fenetreJetons);
  if (!Number.isFinite(jetons) || jetons <= 0) return MAX_INJECT_PER_SKILL; // inconnu : plafond historique
  const quart = Math.floor(jetons * 0.25);
  return Math.max(400, Math.min(MAX_INJECT_PER_SKILL, quart * 4));
}

const STOP_MOTS = ['le', 'la', 'les', 'un', 'une', 'des', 'de', 'du', 'ce', 'cette', 'sur', 'pour',
  'dans', 'avec', 'et', 'ou', 'en', 'au', 'aux', 'mon', 'ma', 'mes', 'the', 'je', 'tu', 'peux',
  'veux', 'fais', 'fait', 'utilise', 'stp', 'moi'];

function plierTexte(texte) {
  return String(texte || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
}

function motsCles(texte) {
  return String(texte || '').toLowerCase()
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9_ -]+/g, ' ')
    .split(/\s+/)
    .filter((t) => t && t.length > 2 && STOP_MOTS.indexOf(t) === -1);
}

/**
 * Choisit le skill actif qui correspond le mieux a la demande (moteur seul,
 * aucun modele). Retourne { nom, score } ou null. Un score minimum est exige :
 * mieux vaut ne rien charger que saturer le contexte avec un skill hors sujet.
 */
function matchSkill(home, projectRoot, demande, opts) {
  const o = opts || {};
  const cible = motsCles(demande);
  if (!cible.length) return null;
  const seuil = Number.isFinite(o.seuil) ? o.seuil : 2;
  let best = null;
  const demandePliee = plierTexte(demande);
  for (const s of listSkills(home, projectRoot)) {
    if (!s.active || s.broken) continue;
    if (o.exclude && o.exclude.indexOf(s.scope + '/' + s.name) !== -1) continue;
    // Si l'utilisateur NOMME le skill, on ne le charge pas d'office : il passe
    // par la mention @nom ou par l'outil skill_load, et le modele decide.
    // Le moteur ne charge que ce que la demande evoque SANS le nommer.
    if (plierTexte(s.name).length > 2 && demandePliee.indexOf(plierTexte(s.name)) !== -1) continue;
    const mots = motsCles(s.name + ' ' + (s.description || ''));
    let score = 0;
    for (const t of cible) if (mots.indexOf(t) !== -1) score += 1;
    if (score >= seuil && (!best || score > best.score)) best = { nom: s.name, scope: s.scope, score };
  }
  return best;
}

/**
 * Charge UN skill pour UNE tache, dans le budget de la fenetre.
 * Retourne { ok, name, scope, text, tronque, budget, fenetre }.
 */
function loadSkillPourTache(home, projectRoot, nom, opts) {
  const o = opts || {};
  const r = loadSkillText(home, projectRoot, nom, { maxChars: budgetSkill(o.fenetreJetons) });
  if (!r.ok) return r;
  return Object.assign({}, r, { budget: budgetSkill(o.fenetreJetons), fenetre: o.fenetreJetons || null });
}

// P54-2: full instructions of ONE skill, on demand (name may be "scope/name"
// or just the name, project scope first). Returns { ok, name, scope, text }.
function loadSkillText(home, projectRoot, name, opts) {
  const raw = String(name || '').trim();
  if (!raw) return { ok: false, code: 'bad_args', error: 'skill: name requis.' };
  let wantScope = '';
  let wantName = raw;
  const sl = raw.indexOf('/');
  if (sl > 0) { wantScope = raw.slice(0, sl); wantName = raw.slice(sl + 1); }
  if (!validName(wantName)) return { ok: false, code: 'bad_args', error: 'nom de skill invalide.' };
  const skills = listSkills(home, projectRoot);
  const candidates = skills.filter((s) => !s.broken && s.name === wantName && (!wantScope || s.scope === wantScope));
  // project first (more specific), then global
  candidates.sort((a, b) => (a.scope === b.scope ? 0 : (a.scope === 'project' ? -1 : 1)));
  const hit = candidates[0];
  if (!hit) return { ok: false, code: 'not_found', error: 'skill introuvable : ' + wantName.slice(0, 60) };
  if (!hit.active) return { ok: false, code: 'not_active', error: 'skill inactif : ' + hit.scope + '/' + hit.name + ' (activez-le dans Agent Extensions).' };
  const dir = scopeDir(home, projectRoot, hit.scope);
  const rf = dir ? readSkillFile(path.join(dir, hit.name)) : { ok: false, code: 'no_skill_md' };
  if (!rf.ok) return { ok: false, code: rf.code, error: 'SKILL.md illisible.' };
  const sm = skillMeta(hit.name, rf.text);
  if (!sm.ok) return { ok: false, code: sm.code, error: 'skill invalide.' };
  let body = sm.meta.body.trim();
  // E3-2 : plafond = min(constante, budget demande) ; 25 % de la fenetre quand
  // le budget est fourni par l'appelant.
  const cap = Math.min(MAX_INJECT_PER_SKILL,
    Number.isFinite((opts || {}).maxChars) && (opts || {}).maxChars > 0 ? (opts || {}).maxChars : MAX_INJECT_PER_SKILL);
  let tronque = false;
  if (body.length > cap) { body = body.slice(0, cap) + '\n[...tronque...]'; tronque = true; }
  return { ok: true, name: hit.name, scope: hit.scope, text: body, tronque, cap };
}

// ---- import (preview then activate) --------------------------------------
function isGitSource(src) {
  if (typeof src !== 'string' || !src) return false;
  if (/^https:\/\//.test(src)) return true;
  if (/^file:\/\//.test(src)) return true;
  if (/^[A-Za-z0-9._-]+@[A-Za-z0-9._-]+:.+$/.test(src)) return true; // scp-like
  return false;
}

function copyTreeCapped(src, dst, st) {
  const entries = fs.readdirSync(src, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1));
  for (const e of entries) {
    if (e.name === '.git' || e.name === 'node_modules') { st.skipped.push(e.name + '/ (ignore)'); continue; }
    if (st.files >= MAX_IMPORT_FILES) { st.skipped.push('... (limite ' + MAX_IMPORT_FILES + ' fichiers)'); break; }
    const s = path.join(src, e.name);
    const d = path.join(dst, e.name);
    if (e.isSymbolicLink()) { st.skipped.push(e.name + ' (lien symbolique ignore)'); continue; }
    if (e.isDirectory()) { fs.mkdirSync(d, { recursive: true }); copyTreeCapped(s, d, st); continue; }
    if (!e.isFile()) continue;
    const sz = fs.statSync(s).size;
    if (st.bytes + sz > MAX_IMPORT_BYTES) { st.skipped.push(e.name + ' (limite taille)'); continue; }
    fs.copyFileSync(s, d);
    st.files += 1; st.bytes += sz;
  }
}

function listRelFiles(dir) {
  const out = [];
  const walk = (d, rel) => {
    let entries = [];
    try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch (_) { return; }
    for (const e of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
      if (e.isSymbolicLink()) continue;
      const r = rel ? rel + '/' + e.name : e.name;
      if (e.isDirectory()) { if (e.name !== '.git') walk(path.join(d, e.name), r); }
      else if (e.isFile()) out.push(r);
    }
  };
  walk(dir, '');
  return out.slice(0, MAX_IMPORT_FILES);
}

function findSkillRoot(staged) {
  if (fs.existsSync(path.join(staged, 'SKILL.md'))) return staged;
  let entries = [];
  try { entries = fs.readdirSync(staged, { withFileTypes: true }); } catch (_) { return null; }
  const dirs = entries.filter((e) => e.isDirectory() && e.name !== '.git').map((e) => e.name).sort();
  for (const d of dirs) {
    if (fs.existsSync(path.join(staged, d, 'SKILL.md'))) return path.join(staged, d);
  }
  return null;
}

function runGit(args, opts) {
  return new Promise((resolve) => {
    let child = null;
    try {
      child = childProcess.spawn('git', args, { shell: false, timeout: 60000,
        env: Object.assign({}, process.env, { GIT_TERMINAL_PROMPT: '0' }) });
    } catch (e) { resolve({ ok: false, error: String((e && e.message) || e) }); return; }
    let err = '';
    if (child.stderr) child.stderr.on('data', (c) => { err += c; });
    child.on('error', (e) => resolve({ ok: false, error: String((e && e.message) || e) }));
    child.on('close', (code) => resolve({ ok: code === 0, error: err.slice(0, 400) }));
    if (opts && opts.timeoutMs) setTimeout(() => { try { child.kill('SIGKILL'); } catch (_) {} }, opts.timeoutMs);
  });
}

function pruneStaging(home) {
  const dir = stagingDir(home);
  let entries = [];
  try { entries = fs.readdirSync(dir); } catch (_) { return; }
  const now = Date.now();
  for (const e of entries) {
    if (!STAGE_RE.test(e)) continue;
    try {
      const st = fs.statSync(path.join(dir, e));
      if (now - st.mtimeMs > STAGE_TTL_MS) fs.rmSync(path.join(dir, e), { recursive: true, force: true });
    } catch (_) {}
  }
}

function listStaged(home) {
  const dir = stagingDir(home);
  let entries = [];
  try { entries = fs.readdirSync(dir); } catch (_) { return []; }
  return entries.filter((e) => STAGE_RE.test(e)).sort();
}

// Stage a copy for preview. NOTHING is installed. Returns metadata or a
// coded error; staging dir is removed on failure.
async function previewImport(home, source) {
  pruneStaging(home);
  if (typeof source !== 'string' || !source.trim() || source.length > 2000) {
    return { ok: false, code: 'bad_source', error: 'source invalide.' };
  }
  const src = source.trim();
  const stagingId = crypto.randomBytes(8).toString('hex');
  const staged = path.join(stagingDir(home), stagingId);
  const fail = (code, error) => {
    try { fs.rmSync(staged, { recursive: true, force: true }); } catch (_) {}
    return { ok: false, code, error };
  };
  try { fs.mkdirSync(staged, { recursive: true }); }
  catch (_) { return { ok: false, code: 'staging_failed', error: 'zone de transit inaccessible.' }; }
  const warnings = [];
  if (isGitSource(src)) {
    const g = await runGit(['clone', '--depth', '1', '--', src, staged + '-repo'], { timeoutMs: 60000 });
    if (!g.ok) {
      try { fs.rmSync(staged + '-repo', { recursive: true, force: true }); } catch (_) {}
      return fail('git_failed', 'clone git impossible: ' + String(g.error || 'git indisponible ?').slice(0, 200));
    }
    try {
      const st = { files: 0, bytes: 0, skipped: [], list: [] };
      copyTreeCapped(staged + '-repo', staged, st);
      warnings.push(...st.skipped);
    } catch (e) {
      try { fs.rmSync(staged + '-repo', { recursive: true, force: true }); } catch (_) {}
      return fail('copy_failed', 'copie impossible: ' + String((e && e.message) || e).slice(0, 160));
    }
    try { fs.rmSync(staged + '-repo', { recursive: true, force: true }); } catch (_) {}
  } else {
    let st = null;
    try { st = fs.statSync(src); } catch (_) { return fail('bad_source', 'dossier local introuvable.'); }
    if (!st.isDirectory()) return fail('bad_source', 'la source locale doit etre un dossier.');
    try {
      const cst = { files: 0, bytes: 0, skipped: [], list: [] };
      copyTreeCapped(src, staged, cst);
      warnings.push(...cst.skipped);
    } catch (e) { return fail('copy_failed', 'copie impossible: ' + String((e && e.message) || e).slice(0, 160)); }
  }
  const root = findSkillRoot(staged);
  if (!root) return fail('no_skill_md', 'SKILL.md introuvable (racine ou un sous-dossier).');
  const dirName = path.basename(root);
  const rf = readSkillFile(root);
  if (!rf.ok) return fail(rf.code, rf.error);
  const sm = skillMeta(dirName === staged ? 'skill' : dirName, rf.text);
  if (!sm.ok) return fail(sm.code, sm.error);
  return { ok: true, stagingId, source: src.length > 300 ? src.slice(0, 300) : src,
    name: sm.meta.name, version: sm.meta.version, description: sm.meta.description,
    files: listRelFiles(staged), warnings,
    excerpt: sm.meta.body.trim().slice(0, 1500) };
}

function discardStaged(home, stagingId) {
  if (!STAGE_RE.test(String(stagingId || ''))) return { ok: false, error: 'identifiant de transit invalide.' };
  try { fs.rmSync(path.join(stagingDir(home), stagingId), { recursive: true, force: true }); } catch (_) {}
  return { ok: true };
}

// Install a staged preview, then activate it. Refuses to overwrite.
function activateStaged(home, projectRoot, stagingId, scope, name) {
  if (!STAGE_RE.test(String(stagingId || ''))) return { ok: false, error: 'identifiant de transit invalide.' };
  const dir = scopeDir(home, projectRoot, scope);
  if (!dir) return { ok: false, error: scope === 'project' ? 'racine projet requise pour le scope project.' : 'scope invalide (global|project).' };
  const staged = path.join(stagingDir(home), stagingId);
  const root = findSkillRoot(staged);
  if (!root) return { ok: false, error: 'transit introuvable ou expire.' };
  const rf = readSkillFile(root);
  if (!rf.ok) return { ok: false, error: rf.error };
  const sm = skillMeta(path.basename(root), rf.text);
  if (!sm.ok) return { ok: false, error: sm.error };
  const finalName = name !== undefined && name !== null && String(name) !== '' ? String(name) : sm.meta.name;
  if (!validName(finalName)) return { ok: false, error: 'nom de skill invalide.' };
  const dest = path.join(dir, finalName);
  if (fs.existsSync(dest)) return { ok: false, error: 'un skill porte deja ce nom (' + scope + '/' + finalName + ').' };
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.mkdirSync(dest);
    const st = { files: 0, bytes: 0, skipped: [], list: [] };
    copyTreeCapped(staged, dest, st);
  } catch (e) {
    try { fs.rmSync(dest, { recursive: true, force: true }); } catch (_) {}
    return { ok: false, error: 'installation impossible: ' + String((e && e.message) || e).slice(0, 160) };
  }
  discardStaged(home, stagingId);
  const state = loadState(home);
  state.active[stateKey(scope, finalName)] = true;
  saveState(home, state);
  return { ok: true, scope, name: finalName, active: true };
}

function deleteSkill(home, projectRoot, scope, name) {
  if (scope !== 'global' && scope !== 'project') return { ok: false, error: 'scope invalide (global|project).' };
  if (!validName(name)) return { ok: false, error: 'nom de skill invalide.' };
  const dir = scopeDir(home, projectRoot, scope);
  if (!dir) return { ok: false, error: 'racine projet requise pour le scope project.' };
  const dest = path.join(dir, name);
  if (!fs.existsSync(dest)) return { ok: false, error: 'skill introuvable: ' + scope + '/' + name };
  try { fs.rmSync(dest, { recursive: true, force: true }); } catch (e) {
    return { ok: false, error: 'suppression impossible: ' + String((e && e.message) || e).slice(0, 160) };
  }
  const state = loadState(home);
  delete state.active[stateKey(scope, name)];
  try { saveState(home, state); } catch (_) {}
  return { ok: true };
}

module.exports = {
  loadSkillText, loadSkillPourTache, matchSkill, budgetSkill,
  globalDir, projectDir, stagingDir, validName,
  listSkills, setActive, activeSkillsText,
  previewImport, activateStaged, discardStaged, listStaged, deleteSkill,
  parseSkillMd,
};
