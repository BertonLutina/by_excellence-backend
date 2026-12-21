const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const service = require('../services/adminPanelService');
const User = require('../models/User');
const Admin = require('../models/Admin');
const Client = require('../models/Client');
const Provider = require('../models/Provider');
const accountDeletion = require('../services/accountDeletionService');
const { executeSQL } = require('../db/db');
const { sendMail } = require('../utils/mailer');
const { resetPasswordEmail } = require('../utils/emailTemplates');
const { adminAccessFor } = require('../middleware/adminPermission');
const { ADMIN_PERMISSIONS, isSuperAdminEmail, parsePermissions, cleanPermissions } = require('../utils/adminAccess');

const EMAIL_RE = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]{2,}$/;
const cleanName = (v) => String(v ?? '').replace(/[\u0000-\u001f\u007f<>`]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 150);

function handleError(res, err) {
  if (err?.status) return res.status(err.status).json({ error: err.message });
  return res.status(500).json({ error: 'Server error' });
}

const presentAdmin = (row) => ({
  id: row.id,
  user_id: row.user_id,
  full_name: row.full_name,
  email: row.email,
  status: row.status,
  is_email_verified: row.is_email_verified,
  created_at: row.created_at,
  is_super: isSuperAdminEmail(row.email),
  permissions: parsePermissions(row.permissions),
});

async function adminRow(id) {
  const rows = await executeSQL(
    'SELECT a.id, a.user_id, a.full_name, a.status, a.permissions, a.created_at, u.email, u.is_email_verified FROM admins a LEFT JOIN users u ON u.id = a.user_id WHERE a.id = ? LIMIT 1',
    [id],
  );
  return (Array.isArray(rows) ? rows[0] : rows) || null;
}

/** Envoie l'invitation (lien pour choisir son mot de passe) à un compte créé par un admin. */
async function invite(user) {
  const token = await User.setResetToken(user.id);
  await sendMail({
    to: user.email,
    subject: 'Votre compte By Excellence African Services',
    html: resetPasswordEmail({ full_name: user.full_name, token }),
  });
}

/** Crée un compte avec un mot de passe aléatoire inutilisable ; la personne choisit le sien via le lien reçu. */
async function createUserWithRole({ email, full_name, role }) {
  const clean = String(email || '').trim().toLowerCase();
  if (!EMAIL_RE.test(clean) || clean.length > 190) throw Object.assign(new Error('Invalid email'), { status: 400 });
  if (await User.findByEmail(clean)) throw Object.assign(new Error('Email already used'), { status: 409 });
  const password_hash = await bcrypt.hash(crypto.randomBytes(24).toString('hex'), 10);
  const created = await User.create({ email: clean, password_hash, full_name: cleanName(full_name) || null, role_id: role });
  await User.setEmailVerified(created.id);
  return created;
}

exports.access = async (req, res) => {
  try {
    const a = await adminAccessFor(req.user.id);
    return res.json({ is_super: a.super, permissions: a.super ? ADMIN_PERMISSIONS : a.permissions, all_permissions: ADMIN_PERMISSIONS });
  } catch (err) {
    return handleError(res, err);
  }
};

exports.list = async (req, res) => {
  try {
    const rows = await service.listAdmins(req.query);
    const ids = rows.map((r) => r.id);
    const full = ids.length
      ? await executeSQL(`SELECT id, permissions FROM admins WHERE id IN (${ids.map(() => '?').join(',')})`, ids)
      : [];
    const perms = new Map((Array.isArray(full) ? full : []).map((r) => [r.id, r.permissions]));
    return res.json(rows.map((r) => presentAdmin({ ...r, permissions: perms.get(r.id) })));
  } catch (err) {
    return handleError(res, err);
  }
};

exports.create = async (req, res) => {
  try {
    const permissions = cleanPermissions(req.body?.permissions);
    if (permissions === null) return res.status(400).json({ error: 'Invalid permissions' });
    const user = await createUserWithRole({ email: req.body?.email, full_name: req.body?.full_name, role: 'admin' });
    const admin = await Admin.findByUserId(user.id);
    if (!admin) return res.status(500).json({ error: 'Server error' });
    await executeSQL('UPDATE admins SET permissions = ? WHERE id = ?', [JSON.stringify(permissions), admin.id]);
    let invited = true;
    try { await invite(user); } catch { invited = false; }
    return res.status(201).json({ ...presentAdmin(await adminRow(admin.id)), invited });
  } catch (err) {
    return handleError(res, err);
  }
};

/** Modifie le nom et/ou les pages d'un admin. Les admins « rois » ne se modifient pas. */
exports.update = async (req, res) => {
  try {
    const row = await adminRow(req.params.id);
    if (!row) return res.status(404).json({ error: 'Not found' });
    if (isSuperAdminEmail(row.email)) return res.status(403).json({ error: 'Super admin cannot be edited', code: 'SUPER_ADMIN_PROTECTED' });
    if (req.body?.permissions !== undefined) {
      const permissions = cleanPermissions(req.body.permissions);
      if (permissions === null) return res.status(400).json({ error: 'Invalid permissions' });
      await executeSQL('UPDATE admins SET permissions = ? WHERE id = ?', [JSON.stringify(permissions), row.id]);
    }
    if (req.body?.full_name !== undefined) {
      const name = cleanName(req.body.full_name);
      if (!name) return res.status(400).json({ error: 'Name required' });
      await executeSQL('UPDATE admins SET full_name = ? WHERE id = ?', [name, row.id]);
      await executeSQL('UPDATE users SET full_name = ? WHERE id = ?', [name, row.user_id]);
    }
    return res.json(presentAdmin(await adminRow(row.id)));
  } catch (err) {
    return handleError(res, err);
  }
};

/** Bloquer / débloquer un admin (status inactive = connexion refusée, sessions ouvertes coupées). */
exports.updateStatus = async (req, res) => {
  try {
    const row = await adminRow(req.params.id);
    if (!row) return res.status(404).json({ error: 'Not found' });
    if (isSuperAdminEmail(row.email) || Number(row.user_id) === Number(req.user.id)) {
      return res.status(403).json({ error: 'This admin cannot be blocked', code: 'SUPER_ADMIN_PROTECTED' });
    }
    const updated = await service.updateAdminStatus(req.params.id, req.body?.status);
    return res.json(presentAdmin({ ...(await adminRow(updated.id)) }));
  } catch (err) {
    return handleError(res, err);
  }
};

exports.remove = async (req, res) => {
  try {
    const row = await adminRow(req.params.id);
    if (!row) return res.status(404).json({ error: 'Not found' });
    if (isSuperAdminEmail(row.email) || Number(row.user_id) === Number(req.user.id)) {
      return res.status(403).json({ error: 'This admin cannot be deleted', code: 'SUPER_ADMIN_PROTECTED' });
    }
    await executeSQL('DELETE FROM users WHERE id = ?', [row.user_id]); // admins est supprimé en cascade
    return res.json({ success: true });
  } catch (err) {
    return handleError(res, err);
  }
};

/** Création d'un compte client ou prestataire par un admin (invitation par e-mail). */
exports.createAccount = async (req, res) => {
  try {
    const role = req.params.role;
    if (role !== 'client' && role !== 'provider') return res.status(400).json({ error: 'Invalid role' });
    const user = await createUserWithRole({ email: req.body?.email, full_name: req.body?.full_name, role });
    let invited = true;
    try { await invite(user); } catch { invited = false; }
    const profile = role === 'client' ? await Client.findByUserId(user.id) : await Provider.findByUserId(user.id);
    return res.status(201).json({ id: profile?.id, user_id: user.id, email: user.email, full_name: user.full_name, invited });
  } catch (err) {
    return handleError(res, err);
  }
};

/** Suppression (anonymisation) d'un client ou prestataire, refusée tant qu'une mission engage de l'argent ou une date. */
exports.deleteAccount = async (req, res) => {
  try {
    const role = req.params.role;
    if (role !== 'client' && role !== 'provider') return res.status(400).json({ error: 'Invalid role' });
    const profile = role === 'client' ? await Client.findById(req.params.id) : await Provider.findById(req.params.id);
    if (!profile?.user_id) return res.status(404).json({ error: 'Not found' });
    const open = await accountDeletion.committedMissions({ userId: profile.user_id, role, providerId: role === 'provider' ? profile.id : null });
    if (open > 0) return res.status(409).json({ error: 'Active missions must be completed or cancelled first', code: 'ACTIVE_MISSIONS' });
    await accountDeletion.anonymize({ userId: profile.user_id, role });
    return res.json({ success: true });
  } catch (err) {
    return handleError(res, err);
  }
};
