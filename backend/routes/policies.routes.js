/**
 * SUDO STUDIO - P74-16 : routes du MODE ETANCHE STRICT.
 *
 *   GET  /api/policies         etat + compteur + derniers refus
 *   POST /api/policies         { sealed_mode: true|false }
 *   GET  /api/policies/status  alias de lecture (utilise par les scripts PC)
 *   GET  /api/policies/audit   derniers evenements d audit reseau
 *
 * Chaque changement est journalise dans <state>/logs/network_audit.log.
 * ASCII only.
 */
'use strict';

const express = require('express');
const router = express.Router();
const fs = require('fs');
const guard = require('../utils/netGuard');

router.get('/api/policies/status', (req, res) => res.json(guard.status()));

router.get('/api/policies', (req, res) => res.json(guard.status()));

router.post('/api/policies', (req, res) => {
  const body = req.body || {};
  if (typeof body.sealed_mode !== 'boolean') {
    return res.status(400).json({ error: 'sealed_mode_boolean_required' });
  }
  const by = (req.user && req.user.username) || req.ip || 'inconnu';
  guard.setSealed(body.sealed_mode, by, body.reason || '');
  return res.json(guard.status());
});

router.get('/api/policies/audit', (req, res) => {
  const st = guard.status();
  let lines = [];
  try {
    lines = fs.readFileSync(st.audit_log, 'utf8').trim().split('\n').filter(Boolean).slice(-200);
  } catch (_) { lines = []; }
  res.json({
    file: st.audit_log,
    count: lines.length,
    events: lines.map((l) => { try { return JSON.parse(l); } catch (_) { return { raw: l }; } }),
  });
});

module.exports = router;
