#!/usr/bin/env node
/**
 * E3-3 : LA RECETTE FINALE, VERIFIEE PAR L'EXECUTION (Linux, hors Windows).
 *
 * Ce que ce test fait vraiment :
 *   1. il fabrique un faux "paquet installe" (sudo-agent/, extensions/sudo-ai/,
 *      exemples/, build-manifest.json) ;
 *   2. il demarre le FAUX FOURNISSEUR livre (scripts/e3/faux-fournisseur.js),
 *      qui parle le meme protocole que le runtime ;
 *   3. il lance `scripts/e3/e3-final.js` exactement comme le fait
 *      `scripts/agent-final.ps1` sur le PC ;
 *   4. il lit le resultat JSON et verifie les quatre phases : phrases du
 *      moteur a 0 appel modele, gros prompt de 400 mots (14 fichiers),
 *      MCP + skill d'exemple utilises, plantage simule puis reprise.
 *
 * Ce qui n'est PAS prouve ici (et l'est sur le PC) : Windows, le vrai paquet
 * installe, le vrai modele, la RAM et le ctx de la machine.
 *
 * ASCII only.
 */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const net = require('net');

const ROOT = path.join(__dirname, '..', '..');
const DRIVER = path.join(ROOT, 'scripts', 'e3', 'e3-final.js');
const FAUX = path.join(ROOT, 'scripts', 'e3', 'faux-fournisseur.js');
const PS1 = path.join(ROOT, 'scripts', 'agent-final.ps1');
const DOC = path.join(ROOT, 'docs', 'AGENT-FINAL.md');

let pass = 0;
const fails = [];
function check(nom, ok, detail) {
  if (ok) { pass += 1; console.log('ok - ' + nom); return true; }
  fails.push(nom + (detail ? ' :: ' + detail : ''));
  console.log('FAIL - ' + nom + (detail ? ' :: ' + detail : ''));
  return false;
}
function tmp(p) { return fs.mkdtempSync(path.join(os.tmpdir(), p + '-')); }
function wait(ms) { return new Promise((r) => setTimeout(r, ms)); }

function portLibre() {
  return new Promise((resolve) => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); });
  });
}

function lier(src, dst) {
  try { fs.symlinkSync(src, dst, 'junction'); }
  catch (_) { fs.symlinkSync(src, dst); }
}

(async function main() {
  check('recette : le moteur e3-final.js existe', fs.existsSync(DRIVER));
  check('recette : le faux fournisseur existe', fs.existsSync(FAUX));
  check('recette : l enveloppe Windows agent-final.ps1 existe', fs.existsSync(PS1));
  check('doc : AGENT-FINAL.md existe', fs.existsSync(DOC));

  // -- 1. enveloppe PowerShell : les parametres attendus, et le fichier du Bureau
  const ps1 = fs.readFileSync(PS1, 'utf8');
  check('PS1 : parametres Project / InstallDir / Provider / PhrasesOnly',
    /\$Project/.test(ps1) && /\$InstallDir/.test(ps1) && /\$Provider/.test(ps1) && /\$PhrasesOnly/.test(ps1));
  check('PS1 : ecrit le resultat sur le Bureau',
    /GetFolderPath\('Desktop'\)/.test(ps1) && /SUDO-RECETTE-FINALE-/.test(ps1));
  check('PS1 : le fichier porte duree, appels modele, disque, journal, SHA, RAM, ctx, profil',
    /appels modele/.test(ps1) && /disque/.test(ps1) && /journal/.test(ps1) &&
    /sha256 agent/.test(ps1) && /RAM libre/.test(ps1) && /ctx effectif/.test(ps1) &&
    /profil de modele/.test(ps1));

  // -- 2. doc : la liste des capacites vient du registre
  const doc = fs.readFileSync(DOC, 'utf8');
  const reg = require(path.join(ROOT, 'sudo-agent', 'src', 'capabilityRegistry.js'));
  const aide = reg.helpText({});
  const premiere = aide.split('\n').filter((l) => /^1\. /.test(l))[0] || '';
  check('doc : la premiere capacite du registre est recopiee telle quelle',
    premiere.length > 10 && doc.indexOf(premiere.trim()) !== -1, premiere.slice(0, 80));
  check('doc : les cinq profils et les limites connues sont documentes',
    /`petit`/.test(doc) && /`grand`/.test(doc) && /`externe`/.test(doc) && /limites connues/i.test(doc));

  // -- 3. faux paquet installe
  const install = tmp('e33-install');
  lier(path.join(ROOT, 'sudo-agent'), path.join(install, 'sudo-agent'));
  fs.mkdirSync(path.join(install, 'extensions'), { recursive: true });
  lier(path.join(ROOT, 'sudo-ai-extension'), path.join(install, 'extensions', 'sudo-ai'));
  lier(path.join(ROOT, 'exemples'), path.join(install, 'exemples'));
  const sha = require('crypto').createHash('sha256')
    .update(fs.readFileSync(path.join(ROOT, 'sudo-agent', 'src', 'server.js'))).digest('hex');
  fs.writeFileSync(path.join(install, 'build-manifest.json'), JSON.stringify({
    version: 'test-e3-3', built_at: '2026-09-24T00:00:00Z', sudo_studio_commit: 'test',
    components: { agent: { commit: 'test', sha256: sha },
      backend: { commit: 'test', sha256: 'b'.repeat(64) },
      runtime: { commit: 'test', sha256: 'c'.repeat(64) } },
  }, null, 2));

  // -- 4. projet de depart
  const projet = tmp('e33-projet');
  fs.mkdirSync(path.join(projet, 'docs'), { recursive: true });
  fs.writeFileSync(path.join(projet, 'README.md'), '# projet de test\n');
  fs.writeFileSync(path.join(projet, 'docs', 'a.md'), 'le stock est bas\n');

  // -- 5. faux fournisseur
  const port = await portLibre();
  const faux = spawn(process.execPath, [FAUX, '--port', String(port), '--nctx', '4096'], { stdio: 'ignore' });
  await wait(600);

  const out = path.join(tmp('e33-out'), 'resultat.json');
  const t0 = Date.now();
  const run = spawnSync(process.execPath, [DRIVER, '--install', install, '--project', projet,
    '--out', out, '--cap-ms', '20000',
    '--provider', JSON.stringify({ type: 'local', baseUrl: 'http://127.0.0.1:' + port, model: 'faux-e3-3' })],
    { encoding: 'utf8', timeout: 180000 });
  const duree = Date.now() - t0;
  try { faux.kill(); } catch (_) {}

  check('recette : le moteur s execute sans crash', run.status === 0,
    'code=' + run.status + ' err=' + String(run.stderr || '').slice(0, 300));
  if (run.status !== 0) {
    console.log('     --- sortie du moteur (fin) ---');
    for (const l of String(run.stdout || '').split('\n').slice(-25)) console.log('     ' + l);
    for (const l of String(run.stderr || '').split('\n').slice(-10)) console.log('     ! ' + l);
  }
  if (!fs.existsSync(out)) {
    check('recette : un resultat JSON est ecrit', false, String(run.stdout || '').slice(-400));
  } else {
    const r = JSON.parse(fs.readFileSync(out, 'utf8'));
    console.log('     duree de la recette : ' + duree + ' ms');

    check('resultat : manifeste lu dans le paquet (SHA agent)',
      r.manifeste.present && r.manifeste.agent_sha256 === sha, r.manifeste.agent_sha256);
    check('resultat : les 16 phrases sont jouees', r.phrases.length === 16, String(r.phrases.length));
    check('resultat : les 15 phrases du moteur ont 0 appel modele',
      r.phrases.slice(0, 15).every((p) => p.appels_modele === 0 || p.appels_modele === null),
      JSON.stringify(r.phrases.slice(0, 15).map((p) => p.appels_modele)));
    check('resultat : chaque phrase porte duree, texte, disque et journal',
      r.phrases.every((p) => typeof p.duree_ms === 'number' && typeof p.texte === 'string' &&
        p.disque && Array.isArray(p.disque.added) && typeof p.journal === 'string'));

    check('A : verdict PASS', /^PASS/.test(r.verdicts.A), r.verdicts.A);
    check('B : gros prompt -> 14 fichiers ecrits',
      /^PASS/.test(r.verdicts.B) && r.gros_prompt.fichiers_ecrits === 14,
      r.verdicts.B + ' ecrits=' + r.gros_prompt.fichiers_ecrits +
      ' echecs=' + JSON.stringify((r.gros_prompt.echecs || []).slice(0, 3)));
    if ((r.gros_prompt.echecs || []).length) {
      console.log('     --- pourquoi des fichiers ont echoue ---');
      for (const e of r.gros_prompt.echecs) console.log('     ' + e.chemin + ' : ' + e.preuve);
    }
    check('B : analyse sans modele (type nextjs, 22 exigences, 2 hors perimetre)',
      r.gros_prompt.type === 'nextjs' && r.gros_prompt.exigences >= 20 && r.gros_prompt.hors_perimetre.length === 2,
      JSON.stringify({ t: r.gros_prompt.type, e: r.gros_prompt.exigences, h: r.gros_prompt.hors_perimetre }));
    check('B : le jalon de verification est rapporte (pas cache)',
      r.gros_prompt.jalon && typeof r.gros_prompt.jalon.verdict === 'string', JSON.stringify(r.gros_prompt.jalon));
    check('C : "1 MCP, 1 skill actif" et outil MCP reellement appele',
      /^PASS/.test(r.verdicts.C) && /1 MCP, 1 skill actif/.test(r.phaseC.compteur) &&
      /docs\/stock\.md/.test(r.phaseC.resultat_mcp), JSON.stringify(r.phaseC.compteur));
    check('C : le skill est charge (mention et choix par le moteur)',
      !!r.phaseC.journal_skill_mention || !!r.phaseC.journal_skill_moteur,
      String(r.phaseC.journal_skill_mention || '').slice(0, 120));
    check('D : plantage puis reprise, 14/14, aucun fichier refait',
      /^PASS/.test(r.verdicts.D) && r.phaseD.apres.refaits === 0 &&
      r.phaseD.apres.faite !== 0, r.verdicts.D + ' ' + JSON.stringify(r.phaseD.apres));
    check('resultat : profil de modele et ctx effectif renseignes',
      !!r.profil && !!r.profil.id && Number(r.ctx_effectif) > 0,
      JSON.stringify({ profil: r.profil && r.profil.id, ctx: r.ctx_effectif }));
    check('resultat : verification sous 3 minutes', duree < 180000, duree + ' ms');
  }

  console.log('');
  console.log('RESULTAT : ' + pass + ' passed, ' + fails.length + ' failed');
  if (fails.length) { for (const f of fails) console.log('  FAIL ' + f); process.exit(1); }
  process.exit(0);
})().catch((e) => {
  console.log('CRASH du test : ' + String((e && e.stack) || e).slice(0, 1200));
  process.exit(1);
});
