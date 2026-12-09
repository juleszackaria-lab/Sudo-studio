'use strict';
/**
 * E2-2 : UN TOUR GUIDE, de bout en bout.
 *
 *   question etroite -> reponse du modele -> blocs -> application fiable
 *   -> verification du projet -> (au plus UNE) reparation -> rapport honnete.
 *
 * Le module ne parle a personne : on lui passe une fonction `chat` (le
 * fournisseur reel en production, un faux dans les tests). Tout ce qu'il
 * mesure est rendu : empreinte du prefixe stable, taille du prompt, durees,
 * blocs appliques, sortie de verification.
 *
 * ASCII only.
 */

const guided = require('./guided');
const edit = require('./editReliable');
const verify = require('./verifyLoop');
const aide = require('./aide');

function maintenant() { return Date.now(); }

/**
 * opt : {
 *   chat: async ({ messages, temperature, maxTokens }) -> { text, usage },
 *   task, root, mode ('fichier'|'edition'|'mixte'), approve (bool),
 *   profilId, maxCycles (1|2), verifier (bool, defaut true), delaiMs,
 *   index (index lexical deja construit), silence (bool)
 * }
 */
async function guidedTurn(opt) {
  const o = opt || {};
  const root = o.root;
  if (typeof o.chat !== 'function') throw new Error('guidedTurn : fonction chat requise');
  if (!root || !edit.dansRacine(root, 'x')) throw new Error('guidedTurn : racine de projet invalide');

  // ---- 1. aide au modele : carte + recherche locale + prefixe stable
  const carte = aide.carteProjet(root);
  const index = o.index || aide.indexLexical(root);
  const pertinents = aide.rechercher(index, o.task, 5);
  const exemples = aide.exemples(o.mode || 'mixte');
  const prefixe = aide.prefixeStable({
    systeme: 'Tu produis des blocs. Tu ne commentes pas. Tu ne mens jamais sur ce que tu as fait.',
    carte: carte.texte,
    exemples: exemples + (pertinents.length
      ? '\n\nFICHIERS PERTINENTS (recherche locale, aucun modele)\n' +
        pertinents.map((p) => '- ' + p.chemin).join('\n')
      : ''),
    consigne: guided.consigneBloc(o.mode || 'mixte'),
  });
  const question = prefixe.texte + '\n\nTACHE : ' + String(o.task || '').slice(0, 1200);
  const mesurePrompt = aide.mesurer(question);

  // ---- 2. premier appel
  const t0 = maintenant();
  const r1 = await o.chat({
    messages: [{ role: 'user', content: question }],
    temperature: aide.temperature(o.profilId),
    maxTokens: o.maxTokens || 900,
  });
  const duree1 = maintenant() - t0;
  const texte1 = String((r1 && r1.text) || '');

  // ---- 3. blocs + application fiable
  const parse1 = guided.parseBlocs(texte1);
  let application = { ecrits: 0, resultats: [], bloquant: false };
  if (parse1.ok && parse1.blocs.length) {
    application = edit.appliquerBlocs(parse1.blocs, { root: root, approve: o.approve === true });
  }

  // ---- 4. verification du projet (2 cycles au maximum)
  let verification = null;
  let duree2 = 0;
  let texte2 = null;
  if (o.verifier !== false && application.ecrits > 0) {
    verification = await verify.boucle({
      root: root, delaiMs: o.delaiMs, maxCycles: o.maxCycles || 2,
      reparer: async (rapport) => {
        // une seule reparation : on renvoie l'ERREUR REELLE, tronquee, et on
        // demande les blocs corriges. Le prefixe reste identique (cache).
        const t1 = maintenant();
        const r2 = await o.chat({
          messages: [
            { role: 'user', content: question },
            { role: 'assistant', content: texte1.slice(0, 4000) },
            { role: 'user', content: 'La verification a echoue :\n' + String(rapport.sortie || '').slice(-1500) +
              '\n\nCorrige en renvoyant UNIQUEMENT les blocs necessaires (meme format).' },
          ],
          temperature: aide.temperature(o.profilId),
          maxTokens: o.maxTokens || 900,
        });
        duree2 = maintenant() - t1;
        texte2 = String((r2 && r2.text) || '');
        const p2 = guided.parseBlocs(texte2);
        if (!p2.ok || !p2.blocs.length) return { corrige: false, detail: 'le modele n a pas renvoye de bloc corrige' };
        const app2 = edit.appliquerBlocs(p2.blocs, { root: root, approve: o.approve === true });
        application.resultats = application.resultats.concat(app2.resultats);
        application.ecrits += app2.ecrits;
        return { corrige: app2.ecrits > 0, detail: app2.ecrits + ' bloc(s) applique(s) apres echec' };
      },
    });
  }

  // ---- 5. rapport honnete
  const statuts = application.resultats.map((r) => r.statut);
  const bilan = buildBilan({ parse1: parse1, application: application, verification: verification });
  return {
    ok: application.ecrits > 0 && (!verification || verification.verdict === 'fait' || verification.verdict === 'non_verifiable'),
    bilan: bilan,
    mesure: {
      prompt: mesurePrompt,
      prefixe: prefixe.empreinte,
      ordrePrefixe: prefixe.ordre,
      carte: carte.mesure,
      fichiersPertinents: pertinents.map((p) => p.chemin),
      dureePremierTourMs: duree1,
      dureeSecondTourMs: duree2,
      usage: (r1 && r1.usage) || null,
      temperature: aide.temperature(o.profilId),
    },
    format: parse1.format,
    blocs: parse1.blocs,
    refus: parse1.refused,
    application: application,
    verification: verification,
    texte1: texte1.slice(0, 4000),
    texte2: texte2 ? texte2.slice(0, 2000) : null,
    statuts: statuts,
  };
}

/** Le rapport que l'utilisateur lit : fait / partiel / non fait, sans enjoliver. */
function buildBilan(x) {
  const p = x.parse1 || {};
  const a = x.application || { resultats: [], ecrits: 0 };
  const v = x.verification;
  if (!p.ok) {
    return { verdict: 'non_fait', texte: 'Aucun bloc applique : ' + (p.reason || 'reponse sans bloc') +
      (p.refused && p.refused.length ? ' (' + p.refused.join(' ; ') + ')' : '') };
  }
  if (!a.ecrits) {
    const refus = (a.resultats || []).filter((r) => r.statut !== 'applique')
      .map((r) => r.chemin + ' : ' + r.detail).slice(0, 4);
    // E4-4 : si le pas a ete annule, le dire (et dire que c'est verifie).
    const tx = a.tx && a.tx.etat === 'restauree'
      ? '\nPAS ANNULE : les fichiers deja ecrits ont ete remis a l identique (' + a.tx.detail + ').'
      : (a.tx && a.tx.etat === 'restauration_incomplete'
        ? '\nATTENTION : restauration INCOMPLETE (' + a.tx.detail + ') : verifiez le disque.' : '');
    return { verdict: 'non_fait',
      texte: 'Aucun fichier ecrit : ' + (refus.join(' | ') || 'blocs refuses') + tx };
  }
  const lignes = [];
  for (const r of a.resultats) {
    lignes.push((r.statut === 'applique' ? 'FAIT' : 'NON FAIT') + ' : ' + r.chemin + ' (' + r.statut + ') - ' + r.detail);
  }
  let verdict = 'partiel';
  if (v && v.verdict === 'fait') verdict = 'fait';
  else if (v && v.verdict === 'non_verifiable') verdict = 'partiel';
  else if (v && v.verdict === 'non_fait') verdict = 'partiel';
  if (!v) verdict = a.bloquant ? 'partiel' : 'fait';
  return { verdict: verdict, texte: lignes.join('\n') + (v ? ('\n' + v.rapport) : '\nAucune verification lancee (projet sans commande detectable)') };
}

module.exports = { guidedTurn, buildBilan };
