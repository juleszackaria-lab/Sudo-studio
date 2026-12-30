#!/usr/bin/env node
/**
 * Tableau « Panneaux x Editions » du README, genere depuis les sources reelles.
 *
 * Sources (aucune valeur recopiee a la main) :
 *   - editions.json                         : quelles fonctionnalites par edition
 *   - scripts/ci/panel-render-test.js       : liste PANELS = les panneaux rendus
 *   - sudo-ai-extension/package.json        : nombre de commandes
 *   - PANEL_INFO ci-dessous                 : fichier source + garde d'edition de
 *                                             chaque panneau (garde relevee dans
 *                                             sudo-ai-extension/extension.js)
 *
 * Usage :
 *   node scripts/ci/gen-panels-table.js          # ecrit le bloc dans README.md
 *   node scripts/ci/gen-panels-table.js --check  # echoue si README ou chiffres divergent
 *
 * Le --check verifie aussi : chaque panneau a un fichier source qui existe ;
 * docs/FEATURES.md a une section par panneau ; aucun « N panneaux » ou
 * « N commandes » ne contredit les sources dans les documents du depot.
 */
'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..', '..');
const CHECK = process.argv.includes('--check');
const BEGIN = '<!-- BEGIN panels-editions (genere par scripts/ci/gen-panels-table.js : ne pas editer a la main) -->';
const END = '<!-- END panels-editions -->';

// Garde d'edition relevee dans sudo-ai-extension/extension.js (guardFeature).
// gate = null : aucune garde sur l'ouverture du panneau.
const PANEL_INFO = {
  doctor:      { name: 'Doctor', file: 'sudo-ai-extension/src/panels/DoctorPanel.js', gate: null,
                 desc: 'diagnostic système, AutoFix' },
  sdk:         { name: 'SDK Manager', file: 'sudo-ai-extension/src/panels/SDKPanel.js', gate: null,
                 desc: '11 SDK : installer, réparer, désinstaller' },
  sdkinstall:  { name: 'SDK Install', file: 'sudo-ai-extension/src/panels/SDKPanel.js', gate: null,
                 desc: 'installations suivies et journalisées' },
  agent:       { name: 'Sudo Agent', file: 'sudo-ai-extension/src/agent/AgentPanel.js', gate: 'agent',
                 desc: 'agent qui modifie le projet, avec approbations' },
  chat:        { name: 'Chat IA', file: 'sudo-ai-extension/src/panels/ChatPanel.js', gate: null,
                 desc: 'discussion avec lecture du projet' },
  runtime:     { name: 'Runtime & modèles', file: 'sudo-ai-extension/src/panels/RuntimePanel.js', gate: null,
                 desc: 'modèles GGUF, sélection, téléchargement explicite' },
  devops:      { name: 'DevOps', file: 'sudo-ai-extension/src/panels/DevOpsPanel.js', gate: 'devops',
                 desc: 'Dockerfile, compose, CI/CD, Kubernetes' },
  env:         { name: 'Environnements reproductibles', file: 'sudo-ai-extension/src/panels/EnvironmentPanel.js', gate: null,
                 desc: 'snapshot, export, synchronisation (clonage : Team et plus)' },
  security:    { name: 'Audit de sécurité', file: 'sudo-ai-extension/src/panels/SecurityPanel.js', gate: 'security',
                 desc: 'accès, secrets, dépendances' },
  duplication: { name: 'Duplication entreprise', file: 'sudo-ai-extension/src/panels/DuplicationPanel.js', gate: 'duplication',
                 desc: 'duplication d\'environnements à grande échelle' },
  central:     { name: 'Gestion centrale', file: 'sudo-ai-extension/src/panels/CentralMgmtPanel.js', gate: 'central',
                 desc: 'utilisateurs, politiques, configuration, audit' },
  license:     { name: 'Licence', file: 'sudo-ai-extension/src/panels/LicensePanel.js', gate: null,
                 desc: 'activer une clé hors ligne, voir l\'édition' },
  providers:   { name: 'Fournisseurs IA', file: 'sudo-ai-extension/src/panels/ProvidersPanel.js', gate: null,
                 desc: 'local ou compatible OpenAI, test de connexion' },
  analysis:    { name: 'Analyse de projet', file: 'sudo-ai-extension/src/panels/ProjectAnalysisPanel.js', gate: null,
                 desc: 'stack, dépendances, sécurité, qualité' },
  logs:        { name: 'Journaux', file: 'sudo-ai-extension/src/panels/LogsPanel.js', gate: null,
                 desc: 'journaux techniques unifiés' },
  extensions:  { name: 'Extensions d\'agent', file: 'sudo-ai-extension/src/panels/AgentExtensionsPanel.js', gate: null,
                 desc: 'MCP, skills, commandes, agents, règles' },
};

const problems = [];
const bad = (m) => problems.push(m);
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

function lirePanels() {
  const src = read('scripts/ci/panel-render-test.js');
  const bloc = src.match(/const PANELS = \[([\s\S]*?)\n\];/);
  if (!bloc) throw new Error('liste PANELS introuvable dans panel-render-test.js');
  const out = [];
  const re = /\['([a-z]+)',\s*'([^']*)'\]/g;
  let m;
  while ((m = re.exec(bloc[1])) !== null) out.push(m[1]);
  return out;
}

const editions = JSON.parse(read('editions.json'));
const ORDER = editions.order;                       // community, team, enterprise
const FEATURES_ALL = new Set();
for (const e of ORDER) for (const f of editions.editions[e].features) FEATURES_ALL.add(f);

const PANELS = lirePanels();
const NB = PANELS.length;
const NB_COMMANDES = JSON.parse(read('sudo-ai-extension/package.json')).contributes.commands.length;

// -- coherence panneaux <-> PANEL_INFO -----------------------------------------
for (const k of PANELS) if (!PANEL_INFO[k]) bad('panneau ' + k + ' absent de PANEL_INFO (gen-panels-table.js)');
for (const k of Object.keys(PANEL_INFO)) if (!PANELS.includes(k)) bad('PANEL_INFO ' + k + ' absent de PANELS');
for (const [k, v] of Object.entries(PANEL_INFO)) {
  if (!fs.existsSync(path.join(ROOT, v.file))) bad('fichier source absent pour ' + k + ' : ' + v.file);
  if (v.gate && !FEATURES_ALL.has(v.gate)) bad('garde inconnue pour ' + k + ' : ' + v.gate);
}

// -- tableau ---------------------------------------------------------------------
const NOMS_EDITION = { community: 'Community', team: 'Team', enterprise: 'Enterprise' };
function cell(k, edition) {
  const g = PANEL_INFO[k].gate;
  if (!g) return '✓';
  return editions.editions[edition].features.includes(g) ? '✓' : '—';
}
function tableau() {
  const lignes = [];
  lignes.push('**' + NB + ' panneaux** dans l\'extension (liste `PANELS` de `scripts/ci/panel-render-test.js`).'
    + ' ✓ = inclus dans l\'édition, — = non inclus.');
  lignes.push('');
  lignes.push('| Panneau | Ce que vous y faites | ' + ORDER.map((e) => NOMS_EDITION[e]).join(' | ') + ' |');
  lignes.push('|---|---|' + ORDER.map(() => ':---:').join('|') + '|');
  for (const k of PANELS) {
    const p = PANEL_INFO[k];
    lignes.push('| ' + p.name + ' | ' + p.desc + ' | ' + ORDER.map((e) => cell(k, e)).join(' | ') + ' |');
  }
  lignes.push('');
  lignes.push('Détail par panneau, avec le fichier source : [`docs/FEATURES.md`](docs/FEATURES.md). '
    + 'Le « Panneau Reproductible » s\'ouvre dans toutes les éditions ; seul son clonage est réservé à Team et plus '
    + '(garde sur `cloneEnvironment`).');
  return BEGIN + '\n' + lignes.join('\n') + '\n' + END;
}

// -- injection README ------------------------------------------------------------
const readmePath = path.join(ROOT, 'README.md');
const readme = fs.readFileSync(readmePath, 'utf8');
const bloc = tableau();
let nouveau;
if (readme.includes(BEGIN) && readme.includes(END)) {
  nouveau = readme.replace(new RegExp(BEGIN.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '[\\s\\S]*?' +
    END.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')), () => bloc);
} else {
  bad('marqueurs du bloc absents du README.md');
  nouveau = readme;
}

// -- coherence des chiffres dans les documents --------------------------------------
const DOCS_CHIFFRES = ['README.md', 'ARCHITECTURE.md', 'sudo-ai-extension/README.md', 'docs/FEATURES.md'];
for (const f of DOCS_CHIFFRES) {
  if (!fs.existsSync(path.join(ROOT, f))) { bad('document absent : ' + f); continue; }
  const t = read(f);
  for (const m of t.matchAll(/\b(\d{1,3})\s+panneaux\b/g)) {
    if (Number(m[1]) !== NB) bad(f + " : « " + m[0] + ' » ≠ ' + NB + ' panneaux (source PANELS)');
  }
  for (const m of t.matchAll(/\b(\d{1,3})\s+commandes\b/g)) {
    if (Number(m[1]) !== NB_COMMANDES) bad(f + " : « " + m[0] + ' » ≠ ' + NB_COMMANDES + ' commandes (package.json)');
  }
}

// -- FEATURES.md : une section par panneau, chaque fichier source cite --------------
const featPath = path.join(ROOT, 'docs/FEATURES.md');
if (fs.existsSync(featPath)) {
  const feat = read('docs/FEATURES.md');
  const sections = (feat.match(/^### /gm) || []).length;
  if (sections !== NB) bad('docs/FEATURES.md : ' + sections + ' sections « ### », attendu ' + NB);
  for (const [k, v] of Object.entries(PANEL_INFO)) {
    if (!feat.includes(v.file)) bad('docs/FEATURES.md ne cite pas la source de ' + k + ' (' + v.file + ')');
  }
} else {
  bad('docs/FEATURES.md absent');
}

if (CHECK) {
  if (nouveau !== readme) bad('README.md : bloc panels-editions non à jour (lancer sans --check)');
  if (problems.length) {
    console.log('gen-panels-table --check : ECHEC');
    for (const p of problems) console.log('  - ' + p);
    process.exit(1);
  }
  console.log('gen-panels-table --check : OK (' + NB + ' panneaux, ' + NB_COMMANDES + ' commandes, ' +
    PANELS.length + ' sources vérifiées)');
  process.exit(0);
}

if (problems.length) {
  console.log('gen-panels-table : ECHEC, rien n\'est écrit');
  for (const p of problems) console.log('  - ' + p);
  process.exit(1);
}
fs.writeFileSync(readmePath, nouveau, 'utf8');
console.log('gen-panels-table : README.md mis à jour (' + NB + ' panneaux, ' + NB_COMMANDES + ' commandes)');
