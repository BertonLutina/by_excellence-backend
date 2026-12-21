const jwt = require('jsonwebtoken');
const { executeSQL } = require('../db/db');
const { JWT_SECRET, ADMIN_HOST } = require('../../constants/constant');
const { loginAllowedOnHost } = require('../utils/adminHost');

const DISABLED_STATUS_SQL = {
  client: 'SELECT status FROM clients WHERE user_id = ? LIMIT 1',
  provider: 'SELECT status FROM providers WHERE user_id = ? LIMIT 1',
  admin: 'SELECT status FROM admins WHERE user_id = ? LIMIT 1',
};

/** A client, provider or admin the administrator deactivated loses the sessions already open. */
async function isDisabledAccount(user) {
  const sql = DISABLED_STATUS_SQL[user?.role];
  if (!sql || !user?.id) return false;
  const rows = await executeSQL(sql, [user.id]);
  const row = Array.isArray(rows) ? rows[0] : rows;
  return row?.status === 'inactive';
}

const authenticate = async (req, res, next) => {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'No token provided' });
  }
  const token = header.slice(7);
  if (!JWT_SECRET) return res.status(500).json({ error: 'Server JWT is not configured' });
  try {
    req.user = jwt.verify(token, JWT_SECRET);
    // Un jeton provisoire de double authentification n'ouvre aucune route.
    if (req.user?.purpose) throw new Error('not a session token');
  } catch {
    return res.status(401).json({ error: 'Invalid or expired token' });
  }
  // Espace admin exclusif à ADMIN_HOST : un jeton admin ne sert à rien sur le site public (et inversement).
  if (!loginAllowedOnHost({ adminHost: ADMIN_HOST, requestHost: req.hostname, role: req.user?.role })) {
    return res.status(403).json({ error: 'Wrong host for this account', code: 'WRONG_HOST' });
  }
  try {
    if (await isDisabledAccount(req.user)) {
      return res.status(401).json({ error: 'This account is disabled', code: 'ACCOUNT_DISABLED' });
    }
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
  return next();
};

/** Sets req.user if valid token present; does not reject. Use for public GET routes. */
const optionalAuth = async (req, res, next) => {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) {
    req.user = null;
    return next();
  }
  const token = header.slice(7);
  if (!JWT_SECRET) {
    req.user = null;
    return next();
  }
  try {
    req.user = jwt.verify(token, JWT_SECRET);
    if (
      req.user?.purpose ||
      !loginAllowedOnHost({ adminHost: ADMIN_HOST, requestHost: req.hostname, role: req.user?.role }) ||
      (await isDisabledAccount(req.user))
    ) req.user = null;
  } catch {
    req.user = null;
  }
  next();
};

const requireRole = (...roles) => (req, res, next) => {
  if (!req.user || !roles.includes(req.user.role)) {
    return res.status(403).json({ error: 'Forbidden' });
  }
  next();
};

module.exports = { authenticate, optionalAuth, requireRole, isDisabledAccount };
