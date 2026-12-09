/**
 * SUDO STUDIO - H1-C (audit 7.5) : ancien compte par defaut.
 *
 * Les versions anterieures a P74 creaient au premier demarrage un compte
 * `admin` dont le mot de passe etait le hash de `admin123`
 * (models/user.model.js). Ce compte peut encore exister sur une installation
 * deja utilisee : la base lowdb n'est jamais effacee par une mise a jour.
 *
 * Ce module ne supprime rien (on ne casse pas une installation qui marche) :
 *   - il DETECTE le compte par defaut en comparant le hash stocke au mot de
 *     passe publie (`admin123`) ;
 *   - il le signale bruyamment au demarrage (console + journal) ;
 *   - il pose `mustChangePassword: true` pour que la connexion soit refusee
 *     tant que le mot de passe n'a pas ete change ;
 *   - la route POST /change-password efface le marqueur.
 *
 * ASCII only.
 */
'use strict';

const bcrypt = require('bcryptjs');
const logger = (() => { try { return require('./logger'); } catch (_) { return null; } })();

// Mot de passe publie des anciennes versions. Il n'est plus accepte nulle
// part : il sert uniquement de temoin pour reconnaitre un compte inchange.
const LEGACY_DEFAULT_PASSWORD = 'admin123';

function model() {
  try { return require('../models/user.model'); } catch (_) { return null; }
}

/** Etat du stock de comptes historiques. Jamais fatal. */
function inspect() {
  const m = model();
  if (!m || typeof m.allUsersSync !== 'function') return { users: 0, legacyDefault: false, usernames: [], file: '' };
  let users = [];
  try { users = m.allUsersSync(); } catch (_) { users = []; }
  const legacy = users.filter((u) => {
    try { return bcrypt.compareSync(LEGACY_DEFAULT_PASSWORD, String(u.password || '')); } catch (_) { return false; }
  });
  return {
    users: users.length,
    legacyDefault: legacy.length > 0,
    usernames: legacy.map((u) => u.username),
    file: m.dbPath || '',
  };
}

/**
 * Au demarrage : avertit et force le changement de mot de passe.
 * Retourne true si un ancien compte par defaut est encore actif.
 */
function warnAndForceChange() {
  const v = inspect();
  if (!v.legacyDefault) return false;
  const m = model();
  try {
    for (const name of v.usernames) {
      const u = m.getUserByUsername(name);
      if (u && !u.mustChangePassword) {
        m.updateUser(u.id, { mustChangePassword: true, mustChangePasswordSetAt: new Date().toISOString() });
      }
    }
  } catch (_) { /* le marquage est best-effort, l'avertissement reste */ }
  const msg = 'SECURITE : le compte "' + v.usernames.join('", "') + '" utilise encore le mot de passe ' +
    'par defaut publie des anciennes versions. Connexion refusee jusqu au changement ' +
    '(POST /change-password avec un jeton local). Base : ' + v.file;
  console.log('\n============================================================\n ' + msg + '\n============================================================\n');
  if (logger) { try { logger.warn(msg); } catch (_) {} }
  return true;
}

/** Vrai si ce compte doit changer de mot de passe avant tout usage. */
function mustChangePassword(user) {
  return !!(user && user.mustChangePassword);
}

module.exports = { inspect, warnAndForceChange, mustChangePassword, LEGACY_DEFAULT_PASSWORD };
