/**
 * SUDO STUDIO - P74-8 : secret et jeton LOCAUX a l'installation.
 *
 * Probleme corrige (trouve en P74) :
 *   - le middleware signait ses jetons avec une constante PUBLIEE dans le code
 *     ('sudo-studio-local-dev-secret-2024') : n'importe quel programme local
 *     pouvait fabriquer un jeton valide ;
 *   - l'extension se connectait avec un compte livre avec le produit
 *     (admin / admin123) ;
 *   - hors NODE_ENV=production, l'API acceptait les appels SANS jeton.
 *
 * Solution : deux fichiers locaux, crees au premier demarrage, lisibles par
 * l'utilisateur seul (0600 quand le systeme le permet) :
 *   <state>/backend/secret.key  : graine de signature des sessions (32 octets)
 *   <state>/backend/token       : jeton d'API local (48 octets), utilise par
 *                                 l'extension sur la MEME machine.
 *
 * Aucune de ces valeurs n'est livree avec le produit : elles naissent sur le
 * poste. Aucun mot de passe par defaut n'existe.
 *
 * ASCII only.
 */
'use strict';

const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

function stateRoot() {
  if (process.env.SUDO_STUDIO_HOME && String(process.env.SUDO_STUDIO_HOME).trim()) {
    return String(process.env.SUDO_STUDIO_HOME);
  }
  const base = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  return path.join(base, 'SudoStudio');
}

function dirOf() { return path.join(stateRoot(), 'backend'); }

function ensureFile(file, bytes) {
  try {
    const st = fs.statSync(file);
    if (st.size > 0) return fs.readFileSync(file, 'utf8').trim();
  } catch (_) { /* a creer */ }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const value = crypto.randomBytes(bytes).toString('hex');
  // 0600 : l'utilisateur seul. Sur Windows ce mode est ignore par Node, mais le
  // dossier %LOCALAPPDATA% est deja prive pour le compte.
  fs.writeFileSync(file, value + '\n', { mode: 0o600 });
  try { fs.chmodSync(file, 0o600); } catch (_) {}
  return value;
}

function secret() {
  if (process.env.SUDO_BACKEND_SECRET && String(process.env.SUDO_BACKEND_SECRET).trim()) {
    return String(process.env.SUDO_BACKEND_SECRET).trim();
  }
  return ensureFile(path.join(dirOf(), 'secret.key'), 32);
}

function localToken() {
  if (process.env.SUDO_BACKEND_TOKEN && String(process.env.SUDO_BACKEND_TOKEN).trim()) {
    return String(process.env.SUDO_BACKEND_TOKEN).trim();
  }
  return ensureFile(path.join(dirOf(), 'token'), 48);
}

/** Chemin du jeton local (lu par l'extension sur la meme machine). */
function tokenPath() { return path.join(dirOf(), 'token'); }

/** Vrai si la valeur fournie est le jeton local (comparaison a temps constant). */
function matchesLocalToken(candidate) {
  const a = String(candidate || '');
  const b = localToken();
  if (!a || !b || a.length !== b.length) return false;
  try { return crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b)); } catch (_) { return false; }
}

module.exports = { stateRoot, dirOf, secret, localToken, tokenPath, matchesLocalToken };
