#!/usr/bin/env node
/**
 * E1-3 : suite PURE (aucun reseau, aucun modele, aucun editeur).
 *
 * Elle verifie la tracabilite du paquet et la recette :
 *   1. le verificateur de manifeste (scripts/ci/verify-build-manifest.js)
 *      accepte un manifeste complet et REFUSE un manifeste absent, tronque ou
 *      sans date de build ;
 *   2. le paquet ne peut pas se compiler sans manifeste (installer.iss) et le
 *      manifeste est livre a la racine ([Files] explicite) ;
 *   3. le packager produit des SHA de 40 caracteres et refuse le contraire
 *      (scripts/ci/build-manifest.ps1) ;
 *   4. la fumee du paquet refuse un manifeste absent, un SHA tronque ou une
 *      date manquante (scripts/smoke/smoke-install.ps1) ;
 *   5. l agent, demarre DANS un dossier en forme de paquet, ecrit dans son
 *      journal l en-tete "# commit: agent=.. backend=.. runtime=.." avec les
 *      SHA DU MANIFESTE (et "manifest=absent" quand il n y en a pas) ;
 *   6. le script de recette joue EXACTEMENT les 16 phrases demandees, sur une
 *      COPIE du projet, et lit le SHA dans le paquet ;
 *   7. l export de diagnostics porte le manifeste de build (build.json).
 *
 * ASCII only.
 */
'use strict';

const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const ROOT = path.join(__dirname, '..', '..');
const AGENT_SRC = path.join(ROOT, 'sudo-agent', 'src');

let passed = 0;
const fails = [];
function check(name, ok, detail) {
    if (ok) { passed += 1; console.log('ok - ' + name); }
    else { fails.push(name + (detail === undefined ? '' : ' :: ' + JSON.stringify(detail))); console.log('FAIL - ' + name + (detail === undefined ? '' : ' :: ' + JSON.stringify(detail))); }
}
function tmp(prefix) { return fs.mkdtempSync(path.join(os.tmpdir(), prefix)); }
function sha40(seed) { return crypto.createHash('sha256').update(String(seed)).digest('hex').slice(0, 40); }

// ---- 1. verificateur de manifeste ----------------------------------------
const { verify } = require(path.join(ROOT, 'scripts', 'ci', 'verify-build-manifest.js'));

function goodManifest(over) {
    const now = new Date().toISOString();
    const ref = sha40('source');
    const mf = {
        version: '5.0.0', date: now, built_at: now, sudo_studio_commit: ref,
        components: {
            agent: { commit: ref, path: 'sudo-agent/src/server.js', sha256: sha40('a') },
            backend: { commit: sha40('be'), equivalent_to: ref, sha256: sha40('b') },
            runtime: { commit: sha40('rt'), equivalent_to: ref, sha256: sha40('c') },
            extension: { commit: ref, version: '1.0.0', sha256: sha40('d') },
            editor: { version: '1.97.2', product: 'Sudo Studio', sha256: sha40('e') },
        },
    };
    if (over) over(mf);
    return mf;
}

const d1 = tmp('e13-good-');
fs.writeFileSync(path.join(d1, 'build-manifest.json'), JSON.stringify(goodManifest()));
const v1 = verify(d1);
check('1a un manifeste complet est accepte (SHA 40 + built_at)', v1.ok === true, v1.checks.filter((c) => !c.ok));

const d2 = tmp('e13-none-');
const v2 = verify(d2);
check('1b un paquet SANS manifeste est refuse', v2.ok === false && v2.checks[0].name === 'manifest-present', v2.checks[0]);

const d3 = tmp('e13-trunc-');
fs.writeFileSync(path.join(d3, 'build-manifest.json'), JSON.stringify(goodManifest((m) => { m.components.agent.commit = 'abc1234'; })));
const v3 = verify(d3);
check('1c un SHA de commit TRONQUE (7) est refuse', v3.ok === false && v3.checks.some((c) => c.name === 'agent-commit-full-40' && !c.ok), v3.checks.filter((c) => !c.ok));

const d4 = tmp('e13-nodate-');
fs.writeFileSync(path.join(d4, 'build-manifest.json'), JSON.stringify(goodManifest((m) => { delete m.built_at; })));
const v4 = verify(d4);
check('1d un manifeste sans date de build est refuse', v4.ok === false && v4.checks.some((c) => c.name === 'built_at' && !c.ok), v4.checks.filter((c) => !c.ok));

const d5 = tmp('e13-ref-');
fs.writeFileSync(path.join(d5, 'build-manifest.json'), JSON.stringify(goodManifest((m) => { m.components.backend.commit = sha40('autre'); delete m.components.backend.equivalent_to; })));
check('1e un composant qui ne correspond pas a la reference est refuse', verify(d5).ok === false);

const d6 = tmp('e13-bom-');
fs.writeFileSync(path.join(d6, 'build-manifest.json'), '\uFEFF' + JSON.stringify(goodManifest()));
check('1f un manifeste ecrit avec BOM reste lisible (PowerShell 5.1)', verify(d6).ok === true);

// ---- 2. installer.iss ----------------------------------------------------
const iss = fs.readFileSync(path.join(ROOT, 'installer.iss'), 'utf8');
check('2a ISCC refuse de compiler sans build-manifest.json', /#if !FileExists\(AddBackslash\(SourcePath\) \+ "build-manifest\.json"\)/.test(iss) && /#error/.test(iss));
check('2b le manifeste est livre a la RACINE du paquet ([Files] explicite)',
    /Source: "build-manifest\.json"; DestDir: "\{app\}"/.test(iss));

// ---- 3. packager : SHA complets + relecture ------------------------------
const packPs1Code = fs.readFileSync(path.join(ROOT, 'scripts', 'ci', 'build-manifest.ps1'), 'utf8');
check('3a le packager ecrit une date de build dediee (built_at)', /built_at\s+= \$buildAt/.test(packPs1Code));
check('3b le packager RELIT le manifeste et exige 40 caracteres pour agent/backend/runtime',
    /\^\[0-9a-f\]\{40\}\$/.test(packPs1Code) && /\$back\.components\.agent\.commit/.test(packPs1Code) &&
    /E1-3/.test(packPs1Code));

// ---- 4. fumees ------------------------------------------------------------
const smoke = fs.readFileSync(path.join(ROOT, 'scripts', 'smoke', 'smoke-install.ps1'), 'utf8');
check('4a la fumee exige des SHA de 40 caracteres', /not a full 40-char sha/.test(smoke));
check('4b la fumee exige la date de build', /built_at missing or invalid/.test(smoke));
check('4c la fumee echoue si le manifeste manque (deja en place)',
    /Get-Content \(Join-Path \$InstallDir 'build-manifest\.json'\)/.test(smoke));

// ---- 5. l agent lit le manifeste DU PAQUET -------------------------------
function fakePackage(withManifest) {
    const dir = tmp('e13-pkg-');
    fs.cpSync(path.join(AGENT_SRC), path.join(dir, 'sudo-agent', 'src'), { recursive: true });
    if (withManifest) {
        fs.writeFileSync(path.join(dir, 'build-manifest.json'), JSON.stringify(goodManifest()));
    }
    return dir;
}

function runAgentOnce(dir, port) {
    return new Promise((resolve) => {
        const logs = path.join(dir, 'logs');
        fs.mkdirSync(logs, { recursive: true });
        const env = Object.assign({}, process.env, {
            SUDO_AGENT_TOKEN: crypto.randomBytes(32).toString('hex'),
            SUDO_AGENT_PORT: '0',
            SUDO_AGENT_PROVIDER: JSON.stringify({ type: 'local', baseUrl: 'http://127.0.0.1:1', model: '' }),
            SUDO_STUDIO_HOME: path.join(dir, 'home'),
            SUDO_STUDIO_LOGS: logs,
            SUDO_AGENT_STORE: path.join(dir, 'store'),
        });
        const child = spawn(process.execPath, [path.join(dir, 'sudo-agent', 'src', 'server.js')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
        let out = '';
        const done = (code) => {
            try { child.kill('SIGKILL'); } catch (_) {}
            setTimeout(() => resolve({ out, logs }), 300);
        };
        child.stdout.on('data', (b) => {
            out += b.toString();
            if (/port|listening|ready/i.test(out) && out.length > 20) setTimeout(() => done(0), 400);
        });
        child.stderr.on('data', (b) => { out += b.toString(); });
        setTimeout(() => done(1), 8000);
    });
}

function readJournal(logs) {
    try {
        const f = fs.readdirSync(logs).filter((x) => /^agent.*\.log$/.test(x)).map((x) => path.join(logs, x))[0];
        return f ? fs.readFileSync(f, 'utf8') : '';
    } catch (_) { return ''; }
}

async function main() {
    const pkgWith = fakePackage(true);
    const r1 = await runAgentOnce(pkgWith, 0);
    const j1 = readJournal(r1.logs);
    const mf1 = goodManifest();
    const line1 = (j1.split('\n').find((l) => l.indexOf('# commit:') === 0) || '').trim();
    check('5a agent.log porte "# commit: agent=<40> backend=<40> runtime=<40>"',
        line1.indexOf('agent=' + mf1.components.agent.commit) !== -1 &&
        line1.indexOf('backend=' + mf1.components.backend.commit) !== -1 &&
        line1.indexOf('runtime=' + mf1.components.runtime.commit) !== -1, line1);
    check('5b agent.log dit d ou vient le manifeste', /manifest=.*build-manifest\.json/.test(line1), line1);
    check('5c agent.log annonce le manifeste present + version',
        /# build-manifest: present/.test(j1) && j1.indexOf('version=' + mf1.version) !== -1);

    const pkgWithout = fakePackage(false);
    const r2 = await runAgentOnce(pkgWithout, 0);
    const j2 = readJournal(r2.logs);
    const line2 = (j2.split('\n').find((l) => l.indexOf('# commit:') === 0) || '').trim();
    check('5d sans manifeste, le journal dit honnetement "inconnu" et "manifest=absent"',
        line2.indexOf('agent=inconnu') !== -1 && line2.indexOf('manifest=absent') !== -1, line2);

    // 5e : le manifeste d un paquet ne doit jamais etre confondu avec celui du depot
    check('5e un paquet SANS manifeste reste refuse par le verificateur', verify(pkgWithout).ok === false);

    // ---- 6. script de recette --------------------------------------------
    const ps1 = fs.readFileSync(path.join(ROOT, 'scripts', 'agent-e1.ps1'), 'utf8');
    const driver = fs.readFileSync(path.join(ROOT, 'scripts', 'e1', 'e1-recette.js'), 'utf8');
    const attendu = [
        'supprime le dossier github',
        'supprime le fichier recette-notes.txt',
        'efface docs',
        'annule le run',
        'fais un audit de s\\u00e9curit\\u00e9',
        "qu'est-ce qui manque",
        'analyse le projet',
        'lance le system doctor',
        'montre le pipeline CI',
        'quel est mon environnement',
        'montre les erreurs recentes',
        'quelle licence',
        'que sais-tu faire',
        '1+1 font combien',
        'combien font 2+298',
        'Explique ce projet',
    ];
    const manquantes = attendu.filter((p) => driver.indexOf(p) === -1);
    check('6a les 16 phrases exactes sont dans le moteur de recette', manquantes.length === 0, manquantes);
    check('6b la recette travaille sur une COPIE (jamais l original)',
        /copyTree\(PROJECT, copy\)/.test(driver) && /projet_original: PROJECT/.test(driver));
    check('6c la recette lit le SHA dans le manifeste DU PAQUET',
        /build-manifest\.json/.test(driver) && /manifeste: manifest/.test(driver));
    check('6d la recette releve duree, appels modele, texte, disque, journal, RAM et ctx',
        /ms: ms/.test(driver) && /appels_modele/.test(driver) && /disque: \{ added/.test(driver) &&
        /ram_libre_mb/.test(driver) && /ctx_effectif/.test(driver));
    check('6e la recette ECHOUE si une phrase du moteur appelle le modele',
        /verdict = bad\.length === 0/.test(driver) && /if \(bad\.length\) process\.exit\(1\)/.test(driver));
    check('6f le script Windows ecrit le resultat sur le Bureau',
        /GetFolderPath\('Desktop'\)/.test(ps1) && /SUDO-RECETTE-E1-/.test(ps1));
    check('6g le script Windows prend un Node (paquet d abord, PATH ensuite)',
        /ELECTRON_RUN_AS_NODE/.test(ps1) && /Get-Command node/.test(ps1));

    // ---- 7. export de diagnostics ----------------------------------------
    const diag = fs.readFileSync(path.join(ROOT, 'sudo-ai-extension', 'src', 'utils', 'diagExport.js'), 'utf8');
    check('7a l export de diagnostics porte le manifeste de build', /push\('build\.json'/.test(diag));
    check('7b versions.json dit si le manifeste est present ou absent', /manifeste (present|absent)/.test(diag));

    console.log('\nE1-3 : ' + passed + ' checks passed, ' + fails.length + ' failed');
    if (fails.length) { console.log('FAILS: ' + fails.join(' | ')); process.exit(1); }
}

main().catch((e) => { console.error(e && e.stack ? e.stack : e); process.exit(1); });
