'use strict';

const { executeSQL } = require('../db/db');
const { isSuperAdminEmail, parsePermissions } = require('../utils/adminAccess');

/** Droits de l'admin connecté, relus en base à chaque appel (jamais déduits du jeton). */
async function adminAccessFor(userId) {
  const rows = await executeSQL(
    'SELECT u.email, a.permissions FROM users u LEFT JOIN admins a ON a.user_id = u.id WHERE u.id = ? LIMIT 1',
    [userId],
  );
  const row = Array.isArray(rows) ? rows[0] : rows;
  if (!row) return { super: false, permissions: [] };
  const sup = isSuperAdminEmail(row.email);
  return { super: sup, permissions: sup ? null : parsePermissions(row.permissions) };
}

/** À placer après authenticate + requireRole('admin') : l'admin doit avoir cette page (ou être « roi »). */
const requireAdminPermission = (key) => async (req, res, next) => {
  try {
    if (req.user?.role !== 'admin') return res.status(403).json({ error: 'Forbidden' });
    const a = await adminAccessFor(req.user.id);
    if (a.super || a.permissions.includes(key)) return next();
    return res.status(403).json({ error: 'Forbidden', code: 'ADMIN_PERMISSION' });
  } catch {
    return res.status(500).json({ error: 'Server error' });
  }
};

/** Réservé à Sandrine et Bertrand : gestion des admins et de leurs droits. */
const requireSuperAdmin = async (req, res, next) => {
  try {
    if (req.user?.role !== 'admin') return res.status(403).json({ error: 'Forbidden' });
    const a = await adminAccessFor(req.user.id);
    if (a.super) return next();
    return res.status(403).json({ error: 'Forbidden', code: 'SUPER_ADMIN_ONLY' });
  } catch {
    return res.status(500).json({ error: 'Server error' });
  }
};

module.exports = { adminAccessFor, requireAdminPermission, requireSuperAdmin };
