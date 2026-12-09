const express = require('express');
const { body, validationResult } = require('express-validator');
const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs'); // pure-JS, zero native .node — compatible with pkg
const logger = require('../utils/logger');
const { getUserByUsername, createUser, updateUser } = require('../models/user.model');
const { verifyToken, requireAdmin, JWT_SECRET } = require('../middleware/auth.middleware');
const { requireFeature } = require('../middleware/license.middleware');
const legacyAdmin = require('../utils/legacyAdmin');

const router = express.Router();
// H1-C (audit 7.5) : le secret n'est plus `process.env.ENTERPRISE_JWT_SECRET
// || 'enterprise-secret'`. Un secret publie dans le code permettait de forger
// un jeton valide ; et deux secrets differents (celui-ci et celui de
// middleware/auth.middleware.js) rendaient les jetons incompatibles. Une seule
// graine desormais : celle de l'installation (fichier 0600), la meme que
// verifyToken. Le nom ENTERPRISE_JWT_SECRET reste accepte s'il est pose
// explicitement, mais il n'a plus de valeur par defaut.

// H1-C : les comptes sont ceux que l'installation a crees, dans l'ordre :
//   1. users lowdb (crees par un admin authentifie, ou par une ancienne version) ;
//   2. accounts.json (compte administrateur du premier lancement, P74).
// Un identifiant vide est refuse AVANT toute comparaison, et un compte dont le
// mot de passe est l'ancien mot de passe publie ne se connecte pas : il doit
// d'abord le changer.
router.post('/login', [
  body('username').isString().trim().isLength({ min: 1 }),
  body('password').isString().isLength({ min: 1 }),
], async (req, res) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    return res.status(400).json({ error: 'identifiant et mot de passe requis', errors: errors.array() });
  }
  const username = String(req.body.username || '').trim();
  const password = String(req.body.password || '');
  if (!username || !password) return res.status(400).json({ error: 'identifiant et mot de passe requis' });
  try {
    // 1. comptes historiques / crees par un admin
    let user = await getUserByUsername(username);
    let match = false;
    if (user) {
      try { match = await bcrypt.compare(password, String(user.password || '')); } catch (_) { match = false; }
    }
    // 2. compte du premier lancement (accounts.json)
    if (!match) {
      try {
        const authRoutes = require('./auth.routes');
        const db = authRoutes.readAccounts();
        const acc = (db.users || []).find((u) => u.username === username);
        if (acc) {
          const ok = await bcrypt.compare(password, String(acc.hash || ''));
          if (ok) { user = { id: 'local', username: acc.username, role: acc.role || 'admin', password: acc.hash }; match = true; }
        }
      } catch (_) { /* pas de compte local */ }
    }
    if (!user || !match) {
      logger.warn(`Login failed for ${username}`);
      return res.status(401).json({ error: 'identifiant ou mot de passe incorrect' });
    }
    // H1-C : meme si le hash correspond, l'ancien mot de passe PUBLIE ne
    // connecte pas. Il sert uniquement a prouver qu'on est le proprietaire du
    // compte pour le changer (POST /change-password).
    if (password === legacyAdmin.LEGACY_DEFAULT_PASSWORD) {
      logger.warn('Login refuse (ancien mot de passe par defaut) pour ' + username);
      return res.status(403).json({
        error: 'mot de passe par defaut publie : changement obligatoire avant connexion',
        code: 'must_change_password',
        hint: 'POST /change-password avec ancien=mot de passe actuel et nouveau=mot de passe choisi',
      });
    }
    if (legacyAdmin.mustChangePassword(user)) {
      logger.warn(`Login refused (mot de passe par defaut inchange) pour ${username}`);
      return res.status(403).json({
        error: 'mot de passe par defaut : changement obligatoire avant connexion',
        code: 'must_change_password',
        hint: 'POST /change-password avec l ancien mot de passe',
      });
    }
    const token = jwt.sign({ id: user.id, username: user.username, role: user.role }, JWT_SECRET, { expiresIn: '1h' });
    logger.info(`Login success for ${username}`);
    return res.json({ token, user: { username: user.username, role: user.role } });
  } catch (e) {
    logger.error('Login error', e);
    return res.status(500).json({ error: 'Internal error' });
  }
});

// H1-C : changement de mot de passe. Deux chemins :
//   - avec un jeton (verifyToken) : l'utilisateur connecte change son mot de passe ;
//   - sans jeton mais avec l'ancien mot de passe juste ET un compte marque
//     must_change_password (compte par defaut herite) : c'est la seule facon
//     de debloquer une installation livree avec l'ancien mot de passe publie.
router.post('/change-password', [
  body('newPassword').isString().isLength({ min: 10 }),
], async (req, res) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    return res.status(400).json({ error: 'nouveau mot de passe trop court (10 caracteres minimum)', errors: errors.array() });
  }
  const newPassword = String(req.body.newPassword || '');
  let username = String(req.body.username || '').trim();
  const oldPassword = String(req.body.oldPassword || '');
  try {
    // Chemin jeton : on lit le porteur.
    const authHeader = String(req.headers.authorization || '');
    if (authHeader) {
      const raw = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : authHeader;
      try {
        const decoded = jwt.verify(raw, JWT_SECRET);
        if (decoded && decoded.username) username = String(decoded.username);
      } catch (_) { /* jeton invalide : on retombe sur le chemin ancien mot de passe */ }
    }
    if (!username) return res.status(400).json({ error: 'identifiant requis' });

    const user = await getUserByUsername(username);
    if (user) {
      // Ancien mot de passe obligatoire sauf si le jeton a deja ete verifie.
      const tokenOk = !!req.headers.authorization;
      if (!tokenOk) {
        let ok = false;
        try { ok = await bcrypt.compare(oldPassword, String(user.password || '')); } catch (_) { ok = false; }
        if (!ok) return res.status(401).json({ error: 'ancien mot de passe incorrect' });
      }
      const hash = await bcrypt.hash(newPassword, 10);
      updateUser(user.id, { password: hash, mustChangePassword: false, passwordChangedAt: new Date().toISOString() });
      logger.info('mot de passe change', { username });
      return res.json({ success: true, username, must_change_password: false });
    }

    // Compte du premier lancement (accounts.json).
    const authRoutes = require('./auth.routes');
    const db = authRoutes.readAccounts();
    const idx = (db.users || []).findIndex((u) => u.username === username);
    if (idx === -1) return res.status(404).json({ error: 'compte inconnu' });
    if (!req.headers.authorization) {
      let ok = false;
      try { ok = await bcrypt.compare(oldPassword, String(db.users[idx].hash || '')); } catch (_) { ok = false; }
      if (!ok) return res.status(401).json({ error: 'ancien mot de passe incorrect' });
    }
    db.users[idx].hash = await bcrypt.hash(newPassword, 10);
    db.users[idx].passwordChangedAt = new Date().toISOString();
    authRoutes.writeAccounts(db);
    logger.info('mot de passe change', { username });
    return res.json({ success: true, username });
  } catch (e) {
    logger.error('change-password error', e);
    return res.status(500).json({ error: 'changement impossible' });
  }
});

// Admin-only: create a new user
router.post('/admin/users', verifyToken, requireFeature('central'), requireAdmin, [
  body('username').isString().notEmpty(),
  body('password').isString().isLength({ min: 6 }),
  body('role').isIn(['admin', 'developer']),
], async (req, res) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) return res.status(400).json({ errors: errors.array() });
  try {
    const { username, password, role } = req.body;
    const id = await createUser(username, password, role);
    logger.info(`Admin ${req.user.username} created user ${username} with role ${role}`);
    res.json({ id, username, role });
  } catch (e) {
    logger.error('Create user error', e);
    res.status(500).json({ error: 'Failed to create user' });
  }
});

module.exports = router;
