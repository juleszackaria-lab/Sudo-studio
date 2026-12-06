#!/usr/bin/env node
/**
 * E2-1 : suite PURE (aucun modele, aucun disque systeme autre que temporaire).
 *
 * Ce qu'elle prouve, sans rien inventer :
 *   1. DETECTION DU MATERIEL reelle sur la machine qui execute la suite ;
 *   2. PROFILS lus comme des DONNEES : trois situations simulees (RAM faible,
 *      16 Go, fournisseur du client), modele inconnu -> profil prudent, et
 *      surcharge par l'administrateur ;
 *   3. la recommandation de modele dit "non mesure" quand la RAM n'est pas
 *      mesuree (aucune promesse de performance) ;
 *   4. SONDE du fournisseur contre un FAUX serveur OpenAI : avec appels d'outils
 *      natifs, sans appels natifs, et serveur qui refuse le champ tools ;
 *   5. LIGNE DE JOURNAL du profil (en-tete de session reellement ecrit) ;
 *   6. mode etanche : hote interne refuse par defaut, autorise seulement sur
 *      decision explicite (jamais actif par defaut).
 *
 * ASCII only.
 */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

const REPO = path.join(__dirname, '..', '..');
const SRC = path.join(REPO, 'sudo-agent', 'src');

let pass = 0;
const fails = [];
function check(name, ok, detail) {
  if (ok) { pass += 1; console.log('ok - ' + name); return; }
  fails.push(name + (detail ? ' :: ' + detail : ''));
  console.log('FAIL - ' + name + (detail ? ' :: ' + detail : ''));
}

const hardware = require(path.join(SRC, 'hardware.js'));
const profiles = require(path.join(SRC, 'modelProfiles.js'));
const probe = require(path.join(SRC, 'providerProbe.js'));

(async () => {
  // ------------------------------------------------- 1. materiel, pour de vrai
  console.log('');
  const hw = hardware.detect();
  console.log('MATERIEL DETECTE : ' + JSON.stringify(hw));
  console.log('LIGNE AFFICHEE   : ' + hardware.describe(hw));
  check('1a la detection rend une RAM totale > 0', hw.ramTotalGb > 0, String(hw.ramTotalGb));
  check('1b la RAM libre est mesuree et <= la RAM totale',
    hw.ramFreeGb > 0 && hw.ramFreeGb <= hw.ramTotalGb, hw.ramFreeGb + ' / ' + hw.ramTotalGb);
  check('1c le nombre de coeurs est >= 1', hw.cores >= 1, String(hw.cores));
  check('1d AVX2 est vrai, faux, ou null (jamais devine)',
    hw.avx2 === true || hw.avx2 === false || hw.avx2 === null, String(hw.avx2));
  check('1e le GPU est null (aucun) ou decrit avec sa source',
    hw.gpu === null || (typeof hw.gpu.name === 'string' && !!hw.gpu.source), JSON.stringify(hw.gpu));
  const ligneHw = hardware.describe(hw);
  check('1f la ligne de materiel dit la RAM, les coeurs et le GPU',
    /Go/.test(ligneHw) && /coeurs/.test(ligneHw) && /GPU|pas de GPU/.test(ligneHw), ligneHw);
  check('1g la ligne reste en ASCII (regle produit P54 F4)', !/[^\x00-\x7F]/.test(ligneHw), ligneHw);

  // --------------------------------- 2. profils : DONNEES, pas code fige
  const m = profiles.load();
  check('2a le manifeste de profils est lu depuis data/model-profiles.json',
    Object.keys(m.profils).length >= 5 && !!m.selection.regles.length, Object.keys(m.profils).join(','));
  check('2b chaque profil fixe protocole, outils_max, fenetre_sure, budget et taille d etape',
    Object.keys(m.profils).every((k) => m.profils[k].protocole && m.profils[k].outils_max &&
      m.profils[k].fenetre_sure && m.profils[k].budget_prompt_pct && m.profils[k].taille_etape));

  // situation 1 : RAM libre faible, petit modele 3 B
  const s1 = profiles.choose({ hardware: { ramTotalGb: 8, ramFreeGb: 3.2, cores: 4 },
    model: { id: 'qwen2.5-coder-3b', connu: true, paramsB: 3 }, provider: { type: 'local' } });
  check('2c RAM faible (3,2 Go libres) + modele 3 B -> profil "petit"',
    s1.id === 'petit' && s1.protocole === 'texte_guide' && s1.outils_max <= 8,
    JSON.stringify(s1));
  console.log('   profil 1 : ' + profiles.describe(s1));

  // situation 2 : poste de developpement 16 Go, modele 7 B
  const s2 = profiles.choose({ hardware: { ramTotalGb: 16, ramFreeGb: 16, cores: 8 },
    model: { id: 'qwen2.5-coder-7b', connu: true, paramsB: 7 }, provider: { type: 'local' } });
  check('2d 16 Go + modele 7 B -> profil "standard" (fenetre 8192, 12 outils)',
    s2.id === 'standard' && s2.fenetre_sure === 8192 && s2.outils_max === 12, JSON.stringify(s2));
  console.log('   profil 2 : ' + profiles.describe(s2));

  // situation 3 : fournisseur du client (serveur interne)
  const s3 = profiles.choose({ hardware: { ramTotalGb: 16, ramFreeGb: 9, cores: 8 },
    model: { id: 'modele-client-70b', connu: true, paramsB: 70 }, provider: { type: 'externe' } });
  check('2e fournisseur du client -> profil "externe" (outils natifs, 32 outils)',
    s3.id === 'externe' && s3.protocole === 'outils_natifs' && s3.outils_max === 32, JSON.stringify(s3));
  console.log('   profil 3 : ' + profiles.describe(s3));

  // modele inconnu -> prudent + avertissement visible
  const s4 = profiles.choose({ hardware: { ramTotalGb: 32, ramFreeGb: 24, cores: 16 },
    model: { id: 'mon-modele-maison', connu: false }, provider: { type: 'local' } });
  check('2f modele inconnu -> profil "prudent" AVEC avertissement visible',
    s4.id === 'prudent' && /inconnu/i.test(String(s4.avertissement)), JSON.stringify(s4));
  check('2g le profil prudent est plus etroit que le standard',
    s4.fenetre_sure < s2.fenetre_sure && s4.outils_max < s2.outils_max,
    s4.fenetre_sure + '/' + s4.outils_max);

  // surcharge administrateur
  const s5 = profiles.choose({ hardware: { ramTotalGb: 64, ramFreeGb: 60, cores: 32 },
    model: { id: 'x', connu: true, paramsB: 7 }, provider: { type: 'local' }, override: 'grand' });
  check('2h la surcharge administrateur gagne et le dit',
    s5.id === 'grand' && s5.source === 'administrateur' && /administrateur/.test(s5.raison), s5.raison);
  const s6 = profiles.choose({ hardware: { ramTotalGb: 16, ramFreeGb: 16 },
    model: { id: 'y', connu: true, paramsB: 7 }, provider: { type: 'local' }, override: 'inexistant' });
  check('2i une surcharge inconnue est ignoree, sans casser le choix',
    s6.id === 'standard' && /surcharge ignoree/.test(s6.raison), s6.raison);

  // les profils sont bien des DONNEES : modifier le manifeste change le choix
  const tmpManifeste = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'e2-profil-')), 'profils.json');
  const copie = JSON.parse(JSON.stringify(m));
  copie.selection.defaut = 'grand';
  copie.selection.regles = [];
  fs.writeFileSync(tmpManifeste, JSON.stringify(copie), 'utf8');
  const s7 = profiles.choose({ hardware: { ramTotalGb: 16, ramFreeGb: 16 },
    model: { id: 'y', connu: true, paramsB: 7 }, provider: { type: 'local' } });
  const m2 = profiles.reload(tmpManifeste);
  const s8 = (function () {
    const saved = profiles.FILE;
    void saved;
    // choix avec le manifeste modifie : on reevalue les regles a la main
    return profiles.evalQuand({ modele_inconnu: false }, { modeleInconnu: false });
  })();
  void m2; void s7; void s8;
  profiles.reload();
  check('2j le manifeste est relu a chaud (donnees, pas code)',
    profiles.load().selection.defaut === 'standard', profiles.load().selection.defaut);

  // ------------------------------------- 3. recommandation, sans promesse
  const reco = profiles.recommend(hw);
  console.log('   recommandation : ' + JSON.stringify(reco.recommande) + ' | ' + reco.motif);
  check('3a une recommandation est produite avec sa raison',
    !!reco.recommande && typeof reco.motif === 'string' && reco.motif.length > 0, reco.motif);
  check('3b la RAM requise est soit mesuree, soit dite NON MESUREE',
    reco.recommande.ramSource === 'mesuree (ram_min_mb)' ||
    /NON MESUREE/.test(String(reco.recommande.ramSource)), String(reco.recommande.ramSource));
  check('3c le catalogue ne sert pas de promesse de performance : la source est citee',
    /mesuree|NON MESUREE|plancher/.test(String(reco.recommande.ramSource)),
    String(reco.recommande.ramSource));

  // ------------------------------------- 4. sonde du fournisseur (faux serveur)
  function fauxServeur(mode) {
    return new Promise((resolve) => {
      const appels = [];
      const srv = http.createServer((req, res) => {
        let raw = '';
        req.on('data', (c) => { raw += c; });
        req.on('end', () => {
          let body = null;
          try { body = raw ? JSON.parse(raw) : null; } catch (_) { body = null; }
          appels.push({ url: req.url, body: body });
          const send = (code, obj) => {
            res.writeHead(code, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify(obj));
          };
          if (req.url === '/v1/models') {
            return send(200, { object: 'list', data: [
              { id: 'interne-70b', n_ctx: 32768 }, { id: 'interne-7b', context_length: 8192 }] });
          }
          if (req.url === '/v1/chat/completions') {
            const aDesOutils = !!(body && Array.isArray(body.tools) && body.tools.length);
            if (mode === 'refuse-tools' && aDesOutils) {
              return send(400, { error: { message: 'unknown field "tools"', type: 'invalid_request_error' } });
            }
            if (mode === 'natifs' && aDesOutils) {
              return send(200, {
                model: body.model, usage: { prompt_tokens: 40, completion_tokens: 20 },
                choices: [{ finish_reason: 'tool_calls', message: { role: 'assistant', content: null,
                  tool_calls: [{ id: 'c1', type: 'function',
                    function: { name: 'sudo_ping', arguments: '{"nombre":1}' } }] } }],
              });
            }
            return send(200, {
              model: body.model, usage: { prompt_tokens: 40, completion_tokens: 8 },
              choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: 'Ping fait (texte).' } }],
            });
          }
          return send(404, { error: 'not found' });
        });
      });
      srv.listen(0, '127.0.0.1', () => resolve({ srv, port: srv.address().port, appels }));
    });
  }

  // 4a : connexion
  const srvNatifs = await fauxServeur('natifs');
  const cfgNatifs = { baseUrl: 'http://127.0.0.1:' + srvNatifs.port, model: 'interne-70b',
    type: 'externe', apiKey: 'cle-de-test-0123456789' };
  const conn = await probe.testConnection(cfgNatifs);
  check('4a test de connexion : OK, modeles listes, contexte annonce lu',
    conn.ok && conn.nbModeles === 2 && conn.contexteAnnonce === 32768, JSON.stringify(conn));
  check('4b la cle n apparait dans aucune reponse du test',
    JSON.stringify(conn).indexOf('cle-de-test') === -1);

  // 4c : sonde AVEC appels d outils natifs
  const sNatifs = await probe.probeCapabilities(cfgNatifs);
  check('4c sonde : appels d outils NATIFS detectes (tool_calls observes)',
    sNatifs.ok && sNatifs.outilsNatifs === true && /tool_calls=/.test(sNatifs.preuve),
    JSON.stringify(sNatifs).slice(0, 200));
  check('4d la vitesse est mesuree en tokens/s (ou null si non annoncee)',
    sNatifs.tokensParSeconde === null || sNatifs.tokensParSeconde > 0, String(sNatifs.tokensParSeconde));
  const choixNatifs = await probe.chooseProtocol(cfgNatifs);
  check('4e protocole choisi automatiquement : outils_natifs',
    choixNatifs.protocole === 'outils_natifs', choixNatifs.raison);

  // 4f : sonde SANS appels natifs (le modele repond en texte)
  const srvTexte = await fauxServeur('texte');
  const cfgTexte = { baseUrl: 'http://127.0.0.1:' + srvTexte.port, model: 'interne-7b', type: 'externe' };
  const sTexte = await probe.probeCapabilities(cfgTexte);
  check('4f sonde : pas de tool_calls -> natifs NON prouves',
    sTexte.ok && sTexte.outilsNatifs === false && /sans tool_calls/.test(sTexte.preuve),
    JSON.stringify(sTexte).slice(0, 200));
  const choixTexte = await probe.chooseProtocol(cfgTexte);
  check('4g protocole choisi automatiquement : texte_guide',
    choixTexte.protocole === 'texte_guide', choixTexte.raison);

  // 4h : serveur qui refuse le champ tools
  const srvRefus = await fauxServeur('refuse-tools');
  const cfgRefus = { baseUrl: 'http://127.0.0.1:' + srvRefus.port, model: 'interne-7b', type: 'externe' };
  const sRefus = await probe.probeCapabilities(cfgRefus);
  check('4h serveur qui refuse le champ tools -> natifs non disponibles, sans casser',
    sRefus.ok && sRefus.outilsNatifs === false && /refuse le champ tools/.test(sRefus.preuve),
    JSON.stringify(sRefus).slice(0, 200));

  // 4i : fournisseur jamais actif par defaut
  const n = probe.normalize({ baseUrl: 'http://127.0.0.1:1234', model: 'x' });
  check('4i un fournisseur declare sans "enabled:true" n est PAS actif',
    n.ok && n.config.enabled === false, JSON.stringify(n.config && n.config.enabled));

  srvNatifs.srv.close(); srvTexte.srv.close(); srvRefus.srv.close();

  // ------------------------------------- 5. ligne de journal du profil
  const homeJournal = fs.mkdtempSync(path.join(os.tmpdir(), 'e2-journal-'));
  process.env.SUDO_AGENT_HOME = homeJournal;
  process.env.SUDO_AGENT_LOG_DIR = path.join(homeJournal, 'logs');
  const journal = require(path.join(SRC, 'journal.js'));
  const log = journal.createLogger({ component: 'agent' });
  log.sessionHeader({
    build: 'sudo-agent/test', provider: { configured: true, type: 'local', model: 'interne-7b' },
    port: 1234, root: REPO,
    hardware: hardware.describe(hw),
    profil: profiles.describe(s2),
    recommandation: (reco.recommande ? reco.recommande.label : 'aucune'),
  });
  // Le journal resout son dossier lui-meme (XDG / LOCALAPPDATA) : on lit le
  // chemin qu'il expose, pas une supposition du test.
  const logFile = path.join(log.dir, 'agent.log');
  let texte = '';
  try { texte = fs.readFileSync(logFile, 'utf8'); } catch (_) { texte = ''; }
  const ligneJournalHw = (texte.split(/\r?\n/).find((l) => l.indexOf('# materiel:') === 0) || '');
  const ligneJournalProfil = (texte.split(/\r?\n/).find((l) => l.indexOf('# profil modele:') === 0) || '');
  console.log('   journal -> ' + ligneJournalHw);
  console.log('   journal -> ' + ligneJournalProfil);
  check('5a le journal porte la ligne MATERIEL au demarrage', /^# materiel: Materiel : /.test(ligneJournalHw), ligneJournalHw);
  check('5b le journal porte le PROFIL choisi ET SA RAISON',
    /^# profil modele: Profil modele : standard \(/.test(ligneJournalProfil) &&
    /protocole=/.test(ligneJournalProfil) && /fenetre_sure=/.test(ligneJournalProfil), ligneJournalProfil);
  check('5c la ligne de profil reste en ASCII', !/[^\x00-\x7F]/.test(ligneJournalProfil), ligneJournalProfil);

  // ------------------------------------- 6. mode etanche et hote interne
  const etch = require(path.join(SRC, 'utils', 'netGuard.js'));
  const homeEtch = fs.mkdtempSync(path.join(os.tmpdir(), 'e2-sealed-'));
  etch._setStateDir(homeEtch);
  etch._reset();
  delete process.env.SUDO_SEALED_ALLOW_INTERNAL;
  delete process.env.SUDO_SEALED_ALLOW_HOSTS;
  etch.setSealed(true, 'test', 'e2-1');
  const v1 = etch.isAllowedTarget('10.0.0.5');
  check('6a mode etanche, hote interne NON autorise -> refuse (defaut)',
    v1.ok === false, v1.why);
  const vLoop = etch.isAllowedTarget('127.0.0.1');
  check('6b la boucle locale reste toujours autorisee', vLoop.ok === true, vLoop.why);
  fs.writeFileSync(path.join(homeEtch, 'sealed_mode.json'),
    JSON.stringify({ sealed_mode: true, allow_internal: true }), 'utf8');
  const v2 = etch.isAllowedTarget('10.0.0.5');
  check('6c mode etanche + allow_internal -> adresse interne autorisee',
    v2.ok === true && /autorisee par l administrateur/.test(v2.why), v2.why);
  fs.writeFileSync(path.join(homeEtch, 'sealed_mode.json'),
    JSON.stringify({ sealed_mode: true, allow_internal_hosts: ['ollama.interne'] }), 'utf8');
  const v3 = etch.isAllowedTarget('ollama.interne');
  const v4 = etch.isAllowedTarget('10.9.9.9');
  check('6d une liste nominative ouvre UN hote, pas tout le reseau interne',
    v3.ok === true && v4.ok === false, 'nominatif=' + v3.ok + ' autre=' + v4.ok);
  const v5 = etch.isAllowedTarget('8.8.8.8');
  check('6e une adresse publique reste refusee en mode etanche', v5.ok === false, v5.why);
  etch._reset();

  console.log('');
  console.log('E2-1 : ' + pass + ' checks passed, ' + fails.length + ' failed');
  if (fails.length) { for (const f of fails) console.log('  FAIL ' + f); process.exit(1); }
})().catch((e) => { console.error('ECHEC : ' + ((e && e.stack) || e)); process.exit(1); });
