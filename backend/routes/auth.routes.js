/**
 * SUDO STUDIO - P74-8 : authentification honnete.
 *
 * Avant (constate) :
 *   POST /api/auth/login  acceptait N'IMPORTE QUEL couple identifiant/mot de
 *                         passe et delivrait un jeton ;
 *   GET  /api/auth/dev-token delivrait un jeton SANS identifiants des que
 *                         NODE_ENV n'etait pas 'production' (cas du produit) ;
 *   l'extension se connectait avec admin / admin123, livre dans le code.
 *
 * Apres :
 *   - aucun compte n'est livre avec le produit ;
 *   - au premier lancement, `GET /api/auth/status` annonce first_launch:true et
 *     `POST /api/auth/register` permet de CREER le compte administrateur (une
 *     seule fois, mot de passe >= 10 caracteres, hache bcrypt) ;
 *   - `POST /api/auth/login` verifie le mot de passe hache ;
 *   - `GET /api/auth/dev-token` refuse toujours (403) ;
 *   - le jeton local de l'installation (fichier 0600, meme machine) reste
 *     accepte par verifyToken pour les appels de l'extension.
 *
 * ASCII only.
 */
'use strict';

const express = require('express');
const bcrypt = require('bcryptjs');
const fs = require('fs');
const path = require('path');
const router = express.Router();
const { generateDevToken, JWT_SECRET } = require('../middleware/auth.middleware');
const installSecret = require('../utils/installSecret');
const logger = require('../utils/logger');

const MIN_PASSWORD = 10;

function accountsPath() { return path.join(installSecret.dirOf(), 'accounts.json'); }

function readAccounts() {
  try {
    const raw = fs.readFileSync(accountsPath(), 'utf8');
    const j = JSON.parse(raw);
    return Array.isArray(j.users) ? j : { users: [] };
  } catch (_) { return { users: [] }; }
}

function writeAccounts(db) {
  const file = accountsPath();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(db, null, 1), { mode: 0o600 });
  try { fs.chmodSync(file, 0o600); } catch (_) {}
}

function passwordProblem(pw) {
  const s = String(pw || '');
  if (s.length < MIN_PASSWORD) return 'mot de passe trop court (minimums ' + MIN_PASSWORD + ' caracteres)';
  if (!/[A-Za-z]/.test(s) || !/[0-9]/.test(s)) return 'mot de passe trop simple (lettres ET chiffres)';
  // Motifs FAIBLES EXACTS seulement : un mot de passe comme "SudoP74solide1"
  // doit passer. On refuse les classiques et les suites evidentes.
  const weak = ['admin', 'admin123', 'password', 'password123', 'motdepasse', 'sudo',
    'sudosudo', '1234567890', 'azertyuiop', 'qwertyuiop'];
  if (weak.indexOf(s.toLowerCase()) !== -1) return 'mot de passe trop devine';
  if (/^(.)\1{5,}$/.test(s)) return 'mot de passe trop devine';
  return null;
}

/** GET /api/auth/status : etat REEL, sans flatterie. */
router.get('/api/auth/status', (req, res) => {
  const db = readAccounts();
  const first = db.users.length === 0;
  res.json({
    mode: process.env.NODE_ENV || 'development',
    product: process.env.SUDO_PRODUCT === '1',
    first_launch: first,
    accounts: db.users.length,
    devTokenAvailable: false,
    // H1-B : deux noms acceptes, un seul comportement (avertissement au demarrage).
    insecure_dev_bypass: process.env.SUDO_DEV_NO_AUTH === '1' || process.env.SUDO_ALLOW_INSECURE_AUTH === '1',
    listen_host: process.env.SUDO_BACKEND_HOST || '127.0.0.1',
    local_token_auth: true,
    password_min_length: MIN_PASSWORD,
    endpoints: {
      register: '/api/auth/register (POST, premier lancement uniquement)',
      login: '/api/auth/login (POST, compte cree)',
      verify: '/api/auth/verify (POST)',
    },
  });
});

/** POST /api/auth/register : creation du compte administrateur (une seule fois). */
router.post('/api/auth/register', async (req, res) => {
  try {
    const db = readAccounts();
    if (db.users.length > 0) {
      return res.status(409).json({
        success: false,
        error: 'un compte existe deja sur cette installation',
        hint: 'utilisez /api/auth/login',
      });
    }
    const username = String((req.body && req.body.username) || '').trim();
    const password = String((req.body && req.body.password) || '');
    if (username.length < 3 || username.length > 40) {
      return res.status(400).json({ success: false, error: 'identifiant invalide (3 a 40 caracteres)' });
    }
    const pb = passwordProblem(password);
    if (pb) return res.status(400).json({ success: false, error: pb });

    const hash = await bcrypt.hash(password, 10);
    writeAccounts({ users: [{ username, hash, role: 'admin', created: new Date().toISOString() }] });
    logger.info('compte administrateur cree', { username });
    const token = generateDevToken(username);
    return res.status(201).json({
      success: true,
      token,
      user: { username, role: 'admin' },
      message: 'compte cree : conservez ce mot de passe, il n est pas recuperable automatiquement',
    });
  } catch (error) {
    logger.error('register failed', { error: error.message });
    return res.status(500).json({ success: false, error: 'creation impossible' });
  }
});

/** POST /api/auth/login : verifie le mot de passe hache. */
router.post('/api/auth/login', async (req, res) => {
  try {
    const username = String((req.body && req.body.username) || '').trim();
    const password = String((req.body && req.body.password) || '');
    const db = readAccounts();
    if (db.users.length === 0) {
      return res.status(409).json({
        success: false,
        first_launch: true,
        error: 'aucun compte sur cette installation',
        hint: 'creez le compte administrateur : /api/auth/register',
      });
    }
    const user = db.users.find((u) => u.username === username);
    // Comparaison constante : on hache meme quand l'utilisateur n'existe pas.
    const hash = user ? user.hash : '$2a$10$invalidinvalidinvalidinvalidinvalidinvalidinvalidinvalidinv';
    let ok = false;
    try { ok = await bcrypt.compare(password, hash); } catch (_) { ok = false; }
    if (!user || !ok) {
      logger.warn('login refuse', { username: username.slice(0, 40) });
      return res.status(401).json({ success: false, error: 'identifiant ou mot de passe incorrect' });
    }
    // H1-C : l'ancien mot de passe publie des versions anterieures ne connecte
    // jamais ; il ne sert qu'a changer le mot de passe.
    if (password === 'admin123') {
      logger.warn('login refuse (mot de passe par defaut publie)', { username: username.slice(0, 40) });
      return res.status(403).json({ success: false, code: 'must_change_password',
        error: 'mot de passe par defaut publie : changement obligatoire',
        hint: 'POST /change-password' });
    }
    const token = generateDevToken(user.username);
    logger.info('login ok', { username: user.username });
    return res.json({ success: true, token, user: { username: user.username, role: user.role || 'admin' } });
  } catch (error) {
    logger.error('login failed', { error: error.message });
    return res.status(500).json({ success: false, error: 'connexion impossible' });
  }
});

/** GET /api/auth/dev-token : refuse toujours. */
router.get('/api/auth/dev-token', (req, res) => {
  return res.status(403).json({
    error: 'endpoint supprime : aucun jeton sans identifiants',
    reason: 'Sudo Studio ne delivre pas de jeton sans compte. Creez le compte administrateur au premier lancement (/api/auth/register), ou utilisez le jeton local de cette installation (fichier "%LOCALAPPDATA%\\SudoStudio\\backend\\token").',
  });
});

/** POST /api/auth/verify : verifie un jeton (session ou jeton local). */
router.post('/api/auth/verify', (req, res) => {
  const token = String((req.body && req.body.token) || '');
  if (!token) return res.status(400).json({ valid: false, error: 'aucun jeton fourni' });
  if (installSecret.matchesLocalToken(token)) {
    return res.json({ valid: true, user: { username: 'local-user', role: 'admin', local: true } });
  }
  try {
    const jwt = require('jsonwebtoken');
    const decoded = jwt.verify(token, JWT_SECRET);
    return res.json({ valid: true, user: decoded });
  } catch (error) {
    return res.json({ valid: false, error: error.message, name: error.name });
  }
});

/**
 * H1-C : compte administrateur d'amorcage, pour les tests et l'installation
 * automatisee. Honore UNIQUEMENT a la creation initiale (aucun compte) :
 * ensuite la variable est ignoree et le journal le dit.
 */
async function ensureBootstrapAdmin() {
  const pw = String(process.env.SUDO_BOOTSTRAP_ADMIN_PASSWORD || '');
  if (!pw) return { created: false, reason: 'variable absente' };
  const db = readAccounts();
  if (db.users.length > 0) return { created: false, reason: 'un compte existe deja' };
  const pb = passwordProblem(pw);
  if (pb) return { created: false, reason: pb };
  const hash = await bcrypt.hash(pw, 10);
  const username = String(process.env.SUDO_BOOTSTRAP_ADMIN_USER || 'admin').trim() || 'admin';
  writeAccounts({ users: [{ username, hash, role: 'admin', created: new Date().toISOString(), bootstrap: true }] });
  logger.warn('compte administrateur cree par SUDO_BOOTSTRAP_ADMIN_PASSWORD (amorcage) : ' + username);
  return { created: true, username };
}

module.exports = router;
module.exports.accountsPath = accountsPath;
module.exports.readAccounts = readAccounts;
module.exports.writeAccounts = writeAccounts;
module.exports.ensureBootstrapAdmin = ensureBootstrapAdmin;
module.exports.MIN_PASSWORD = MIN_PASSWORD;
