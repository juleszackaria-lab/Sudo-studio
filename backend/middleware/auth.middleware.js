/**
 * Simple Authentication Middleware
 * For local development, uses a simple token-based auth
 * In production, this should be replaced with proper JWT + secure storage
 */

const jwt = require('jsonwebtoken');
const logger = require('../utils/logger');
const installSecret = require('../utils/installSecret');

// P74-8 : PLUS AUCUN SECRET PUBLIE. La graine de signature est propre a
// l'installation (fichier local, cree au premier demarrage). L'ancienne
// constante 'sudo-studio-local-dev-secret-2024' etait dans le code livre :
// n'importe quel programme local pouvait forger un jeton valide.
const JWT_SECRET = process.env.JWT_SECRET || installSecret.secret();
const TOKEN_EXPIRY = '12h';

// Le contournement "pas de jeton" n'existe QUE si on le demande explicitement
// (tests automatises). Le produit ne le pose jamais.
// H1-B (audit 7.4) : le nom officiel est SUDO_DEV_NO_AUTH=1 ; l'ancien nom
// SUDO_ALLOW_INSECURE_AUTH=1 reste accepte pour ne pas casser les bancs
// existants. Il est IGNORE si NODE_ENV=production (defense en profondeur) et
// le serveur refuse le mode reseau quand il est arme.
function insecureDevAuth() {
  const armed = process.env.SUDO_DEV_NO_AUTH === '1' || process.env.SUDO_ALLOW_INSECURE_AUTH === '1';
  return armed && process.env.NODE_ENV !== 'production';
}

/**
 * Generate a development token for local use
 */
function generateDevToken(username = 'local-user') {
  const payload = {
    username,
    role: 'developer',
    env: 'local',
    timestamp: Date.now()
  };
  
  return jwt.sign(payload, JWT_SECRET, { expiresIn: TOKEN_EXPIRY });
}

/**
 * Verify JWT token middleware
 */
function verifyToken(req, res, next) {
  try {
    const authHeader = req.headers.authorization;

    // P74-8 : le jeton d'API LOCAL de l'installation (fichier 0600, meme
    // machine) est accepte tel quel : c'est ce que l'extension lit. Il ne
    // circule jamais hors du poste et n'est jamais livre avec le produit.
    if (authHeader) {
      const raw = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : authHeader;
      if (installSecret.matchesLocalToken(raw)) {
        req.user = { username: 'local-user', role: 'admin', local: true };
        return next();
      }
    }

    if (insecureDevAuth() && !authHeader) {
      logger.warn('No auth token provided - allowing because SUDO_ALLOW_INSECURE_AUTH=1 (tests only)');
      req.user = { username: 'local-dev', role: 'developer', insecure: true };
      return next();
    }

    if (!authHeader) {
      return res.status(401).json({ 
        error: 'No authorization token provided',
        hint: 'Include Authorization: Bearer <token> header'
      });
    }

    const token = authHeader.startsWith('Bearer ') 
      ? authHeader.slice(7) 
      : authHeader;

    // Verify token
    const decoded = jwt.verify(token, JWT_SECRET);
    req.user = decoded;
    
    logger.debug('Token verified', { username: decoded.username });
    next();
    
  } catch (error) {
    if (error.name === 'TokenExpiredError') {
      return res.status(401).json({ 
        error: 'Token expired',
        hint: 'Please login again'
      });
    }
    
    if (error.name === 'JsonWebTokenError') {
      // P74-8 : un jeton INVALIDE n'ouvre plus rien, meme en developpement.
      // Seul SUDO_ALLOW_INSECURE_AUTH=1 (tests) le permet.
      logger.warn('Invalid token provided', { error: error.message });
      if (insecureDevAuth()) {
        req.user = { username: 'local-dev', role: 'developer', insecure: true };
        return next();
      }
      return res.status(401).json({ 
        error: 'Invalid token',
        hint: 'Please login again'
      });
    }
    
    logger.error('Auth middleware error', { error: error.message });
    return res.status(500).json({ error: 'Authentication failed' });
  }
}

/**
 * Optional auth middleware (doesn't block if no token)
 */
function optionalAuth(req, res, next) {
  try {
    const authHeader = req.headers.authorization;
    
    if (!authHeader) {
      req.user = { username: 'anonymous', role: 'guest' };
      return next();
    }

    const token = authHeader.startsWith('Bearer ') 
      ? authHeader.slice(7) 
      : authHeader;

    const decoded = jwt.verify(token, JWT_SECRET);
    req.user = decoded;
    
  } catch (error) {
    req.user = { username: 'anonymous', role: 'guest' };
  }
  
  next();
}

/**
 * Check if user has specific role
 */
function requireRole(role) {
  return (req, res, next) => {
    if (!req.user) {
      return res.status(401).json({ error: 'Not authenticated' });
    }
    
    if (req.user.role !== role) {
      return res.status(403).json({ 
        error: 'Insufficient permissions',
        required: role,
        current: req.user.role
      });
    }
    
    next();
  };
}

module.exports = {
  verifyToken,
  optionalAuth,
  requireRole,
  requireAdmin: requireRole('admin'),  // Alias for common admin check
  generateDevToken,
  JWT_SECRET
};
