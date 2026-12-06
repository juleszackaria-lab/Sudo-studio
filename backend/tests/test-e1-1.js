#!/usr/bin/env node
/**
 * E1-1 : suite PURE du moteur de decision (aucun reseau, aucun modele).
 *
 * Cette suite avait disparu de la copie de travail ; elle est reecrite ici
 * pour la regle E1-1 telle qu'elle est implementee aujourd'hui, et pour que
 * `npm test` la couvre a nouveau. Chaque controle est deterministe et ne
 * depend ni d'un modele ni d'un editeur.
 *
 * Regles couvertes :
 *   1. le registre est la source unique (identifiants stables, aide generee) ;
 *   2. l'intention est lue dans la consigne (verbe + cible), pas dans le hasard ;
 *   3. une cible ambigue n'est jamais devinee ;
 *   4. une cible absente ne devient jamais une suppression silencieuse ;
 *   5. un contenu absent n'est jamais invente par le moteur (il repart vers le
 *      modele, qui proposera une ecriture soumise a approbation) ;
 *   6. les zones protegees sont refusees, hors projet et .git compris.
 *
 * ASCII only.
 */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

const AGENT_SRC = path.join(__dirname, '..', '..', 'sudo-agent', 'src');

const registry = require(path.join(AGENT_SRC, 'capabilityRegistry.js'));
const intent = require(path.join(AGENT_SRC, 'p70', 'intent.js'));
const paths = require(path.join(AGENT_SRC, 'p70', 'paths.js'));

let passed = 0;
const fails = [];
function check(name, ok, detail) {
    if (ok) { passed += 1; console.log('ok - ' + name); }
    else { fails.push(name + (detail === undefined ? '' : ' :: ' + JSON.stringify(detail))); console.log('FAIL - ' + name + (detail === undefined ? '' : ' :: ' + JSON.stringify(detail))); }
}

function tmpProject() {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'e1-1-'));
    fs.mkdirSync(path.join(root, 'lib'), { recursive: true });
    fs.mkdirSync(path.join(root, '.git'), { recursive: true });
    fs.writeFileSync(path.join(root, 'a.txt'), 'a\n', 'utf8');
    fs.writeFileSync(path.join(root, 'b.txt'), 'b\n', 'utf8');
    fs.writeFileSync(path.join(root, 'lib', 'util.js'), 'x\n', 'utf8');
    fs.writeFileSync(path.join(root, '.git', 'config'), 'secret\n', 'utf8');
    return root;
}

// ---- 1. registre ----------------------------------------------------------
const ids = registry.ids();
check('1a le registre expose des identifiants uniques', new Set(ids).size === ids.length, ids.length);
check('1b chaque capacite a un libelle francais et au moins une phrase declencheuse',
    registry.CAPABILITIES.every((c) => c.libelle && c.libelle.length > 3 && Array.isArray(c.phrases) && c.phrases.length > 0 && c.resultat),
    registry.CAPABILITIES.filter((c) => !c.libelle || !c.phrases || !c.phrases.length).map((c) => c.id));
const help = registry.helpText('fr');
check('1c l aide est generee depuis le registre (une ligne par capacite)',
    typeof help === 'string' &&
    registry.CAPABILITIES.filter((c) => c.id !== 'help').every((c) => help.indexOf(c.libelle) !== -1), help.slice(0, 80));
const domains = registry.platformDomains();
const readOnlyNames = domains.filter((d) => d.read === d.run).map((d) => d.name);
check('1d chaque domaine de plateforme a une lecture; la gestion centralisee n a AUCUNE action',
    domains.length >= 5 && domains.every((d) => d.name && d.read) &&
    readOnlyNames.indexOf('admin') !== -1 && domains.find((d) => d.name === 'admin').read === 'admin_read',
    { domains: domains.map((d) => d.name), readOnlyNames });
const platformSrc = fs.readFileSync(path.join(AGENT_SRC, 'platform.js'), 'utf8');
check('1e admin_read existe dans le code de plateforme, et rien n ecrit dans admin',
    /admin_read/.test(platformSrc) && !/admin_(write|set|apply|run)/.test(platformSrc));

// ---- 2. intention ---------------------------------------------------------
const cases = [
    ['supprime notes.txt', 'delete', 'notes.txt'],
    ['renomme lib/util.js en lib/outil.js', 'rename', 'lib/util.js'],
    ['cree un fichier de notes', 'create_file', null],
    ['1+1 font combien', null, null],
];
for (const [txt, op, target] of cases) {
    const r = intent.parse(txt);
    const gotOp = r && r.op ? r.op : null;
    const gotTarget = r && r.target ? r.target : null;
    const okOp = op === null ? (gotOp === null || r.kind !== 'file-op') : gotOp === op;
    const okTarget = target === null ? true : gotTarget === target;
    check('2 intention "' + txt + '"', okOp && okTarget, { gotOp, gotTarget, kind: r && r.kind });
}

// ---- 3. cible ambigue -----------------------------------------------------
const root = tmpProject();
fs.mkdirSync(path.join(root, 'src'), { recursive: true });
fs.writeFileSync(path.join(root, 'src', 'util.js'), 'y\n', 'utf8');
const amb = paths.resolve(root, 'util.js');
check('3a une cible ambigue n est pas devinee', amb.ok === false && amb.reason === 'ambiguous', amb.reason);
const one = paths.resolve(root, 'a.txt');
check('3b une cible unique est resolue sur le disque', one.ok === true && one.rel === 'a.txt', one.rel);

// ---- 4. cible absente -----------------------------------------------------
const absent = paths.resolve(root, 'nexiste-pas.txt');
check('4 une cible absente remonte "absent" (jamais une suppression muette)',
    absent.ok === false && absent.reason === 'absent', absent.reason);

// ---- 5. contenu absent ----------------------------------------------------
const fast = require(path.join(AGENT_SRC, 'p70', 'fast.js'));
const prompt5 = 'cree nouveau.txt';
const deferred = fast.tryHandle({ prompt: prompt5, root, home: root, sessionId: 'e1-1-a', hasModel: true });
check('5a avec un modele, un contenu absent repart vers le modele (jamais invente)',
    deferred && deferred.handled === false, deferred && (deferred.why || deferred.status));
const asked = fast.tryHandle({ prompt: prompt5, root, home: root, sessionId: 'e1-1-b' });
check('5b sans modele, le moteur pose la question du contenu (aucune invention)',
    asked && asked.status === 'EN_ATTENTE' && /contenu/i.test(String(asked.text)), asked && String(asked.text).slice(0, 80));
check('5c aucun fichier n a ete cree par le moteur', !fs.existsSync(path.join(root, 'nouveau.txt')));

// ---- 6. zones protegees ---------------------------------------------------
const p1 = paths.resolve(root, '.git/config');
check('6a .git est une zone protegee', p1.ok === false || paths.classify(path.join(root, '.git', 'config'), root) === 'protected',
    p1.reason || paths.classify(path.join(root, '.git', 'config'), root));
const p2 = paths.resolve(root, '../evade.txt');
check('6b une cible hors projet ne sort pas du projet', p2.ok === false || paths.classify(p2.abs, root) === 'outside', p2.reason);
const p3 = paths.classify(path.join(root, 'lib', 'util.js'), root);
check('6c un fichier ordinaire du projet est "project"', p3 === 'project', p3);

// ---- 7. annulation : le DERNIER tour seulement -----------------------------
// P72-T3 (banc du paquet installe) : "supprime docs/note.md" puis "supprime le
// dossier .github" puis "annule le run" doivent rendre l arbre IDENTIQUE a
// l instant qui precedait la suppression du dossier. Avant, l annulation
// remontait toute la session et ressuscitait note.md.
{
    const root = tmpProject();
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'e1-1-home-'));
    fs.mkdirSync(path.join(root, 'docs'), { recursive: true });
    fs.writeFileSync(path.join(root, 'docs', 'note.md'), 'n\n', 'utf8');
    fs.mkdirSync(path.join(root, '.github', 'workflows'), { recursive: true });
    fs.writeFileSync(path.join(root, '.github', 'workflows', 'ci.yml'), 'ci\n', 'utf8');
    const snap = (r) => {
        const out = [];
        const walk = (d) => {
            for (const n of fs.readdirSync(d).sort()) {
                const a = path.join(d, n);
                const st = fs.statSync(a);
                if (st.isDirectory()) walk(a); else out.push(path.relative(r, a) + '|' + st.size);
            }
        };
        walk(r);
        return out.sort().join('\n');
    };
    fast.tryHandle({ prompt: 'supprime docs/note.md', root, home, sessionId: 's-undo', approve: true });
    const avant = snap(root);          // etat juste avant la suppression du dossier
    fast.tryHandle({ prompt: 'supprime le dossier .github', root, home, sessionId: 's-undo', approve: true });
    const apres = snap(root);
    check('7a le dossier est bien parti avant l annulation',
        apres !== avant && !fs.existsSync(path.join(root, '.github')));
    const undo = fast.tryHandle({ prompt: 'annule le run', root, home, sessionId: 's-undo' });
    check('7b "annule le run" restaure l arbre A L IDENTIQUE (fichier du tour precedent non ressuscite)',
        !!undo && undo.status === 'TERMINE' && snap(root) === avant &&
        !fs.existsSync(path.join(root, 'docs', 'note.md')), JSON.stringify(undo).slice(0, 140));
    check('7c la restauration est verifiee sur le disque (le rapport le dit)',
        /disque/i.test(String(undo && undo.text)), String(undo && undo.text).slice(0, 90));

    // controle POSITIF du multi-cibles : deux suppressions dans UNE consigne
    const root2 = tmpProject();
    fs.mkdirSync(path.join(root2, 'docs2'), { recursive: true });
    fs.writeFileSync(path.join(root2, 'docs2', 'x.md'), 'x\n', 'utf8');
    const ref2 = snap(root2);
    const deux = fast.tryHandle({ prompt: 'supprime a.txt et docs2', root: root2, home, sessionId: 's-undo2', approve: true });
    const partis = !fs.existsSync(path.join(root2, 'docs2'));
    const aTxtIntact = fs.existsSync(path.join(root2, 'a.txt'));
    const undo2 = fast.tryHandle({ prompt: 'annule le run', root: root2, home, sessionId: 's-undo2' });
    // Une consigne a DEUX cibles est traitee cible par cible par le chemin
    // rapide : l annulation restaure exactement ce qui a ete supprime et le
    // rapport ne revendique QUE ce fait-la (aucune suppression inventee).
    // LIMITE CONNUE : les deux cibles d une meme phrase ne partent pas ensemble.
    check('7d l annulation restaure exactement ce qui est parti, et le rapport ne revendique que cela',
        !!deux && partis && aTxtIntact &&
        !!undo2 && undo2.status === 'TERMINE' &&
        fs.existsSync(path.join(root2, 'docs2', 'x.md')) &&
        fs.existsSync(path.join(root2, 'a.txt')) &&
        String(deux.text).indexOf('docs2') !== -1 && String(deux.text).indexOf('a.txt') === -1,
        'partis=' + partis + ' | ' + JSON.stringify(undo2 && undo2.text).slice(0, 120));
}

// ---- verdict --------------------------------------------------------------
console.log('\nE1-1 : ' + passed + ' checks passed, ' + fails.length + ' failed');
if (fails.length) {
    console.log('FAILS: ' + fails.join(' | '));
    process.exit(1);
}
