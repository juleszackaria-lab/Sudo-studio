/**
 * SUDO STUDIO - E1-3 : GET /api/platform/edition
 *
 * Defaut corrige (releve par la recette scripts/e1/e1-recette.js) :
 *   l agent demande l edition au backend sur /api/platform/edition
 *   (sudo-agent/src/platform.js, edition()), mais cette route n existait
 *   nulle part cote backend. Reponse en production :
 *     "quelle licence" -> "Edition : inconnue (impossible (backend injoignable))"
 *   et, comme featureAllowed() laisse tout passer quand l edition est
 *   inconnue, les limites d edition n etaient JAMAIS appliquees sur une
 *   installation reelle (une fonction Team repondait comme une fonction
 *   gratuite).
 *
 * Cette route publie donc la seule verite du backend : l edition courante et
 * la carte des fonctions autorisees, calculees par src/license/license.js
 * (signature verifiee, sceau, listes de revocation). Aucune donnee sensible :
 * ni cle, ni empreinte machine.
 *
 * ASCII only.
 */
'use strict';

const express = require('express');
const router = express.Router();
const logger = require('../utils/logger');
const lic = require('../src/license/license');

function featuresFor(editionId) {
    const map = {};
    const ed = lic.EDITIONS[editionId] || lic.EDITIONS.community;
    const all = new Set();
    for (const k of Object.keys(lic.EDITIONS)) {
        for (const f of lic.EDITIONS[k].features) all.add(f);
    }
    for (const f of all) map[f] = ed.features.indexOf(f) !== -1;
    return map;
}

router.get('/api/platform/edition', (req, res) => {
    try {
        const st = lic.getStatus();
        const edition = (st && st.edition) || 'community';
        res.json({
            edition: edition,
            label: (lic.EDITIONS[edition] && lic.EDITIONS[edition].label) || edition,
            features: featuresFor(edition),
            licensed: !!(st && (st.state === 'active' || st.state === 'grace' || st.state === 'sealed')),
            state: (st && st.state) || 'none',
            source: 'backend',
            at: new Date().toISOString(),
        });
    } catch (e) {
        // Jamais d edition inventee : le client doit voir une erreur claire.
        try { logger.error('platform/edition: ' + ((e && e.message) || e)); } catch (_) {}
        res.status(500).json({ error: 'edition indisponible', code: 'edition_error' });
    }
});

module.exports = router;
