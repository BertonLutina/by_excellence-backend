const { companyPatch, isAllowedPhotoUrl } = require('../utils/clientProfile');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const User = require('../models/User');
const { sendMail } = require('../utils/mailer');
const { verificationEmail, resetPasswordEmail } = require('../utils/emailTemplates');
const Client = require('../models/Client');
const Provider = require('../models/Provider');
const Admin = require('../models/Admin');
const ServiceRequest = require('../models/ServiceRequest');
const accountDeletion = require('../services/accountDeletionService');
const { JWT_SECRET, JWT_EXPIRES_IN } = require('../../constants/constant');
const { getEmailPrefs, mergeEmailPrefs } = require('../utils/emailPreferences');
const { getInAppPrefs, mergeInAppPrefs } = require('../utils/inAppNotificationPreferences');

const ID_TO_ROLE = { 1: 'client', 2: 'provider', 3: 'admin' };
const roleString = (user) => (user && user.role != null ? ID_TO_ROLE[user.role] ?? String(user.role) : undefined);

async function buildMePayload(user) {
  const client = await Client.findByUserId(user.id);
  const provider = await Provider.findByUserId(user.id);
  const admin = await Admin.findByUserId(user.id);
  const payload = {
    ...user,
    role: roleString(user),
    email_notifications: getEmailPrefs(user.email_notifications),
    in_app_notifications: getInAppPrefs(user.in_app_notifications),
  };
  if (client) payload.client = client;
  if (provider) payload.provider = provider;
  if (admin) payload.admin = admin;
  return payload;
}

const signToken = (user) =>
  jwt.sign(
    { id: user.id, email: user.email, role: roleString(user), full_name: user.full_name },
    JWT_SECRET,
    { expiresIn: JWT_EXPIRES_IN }
  );

// Rôles qu'on peut choisir à l'inscription publique. Jamais `admin` : ce rôle
// ne se donne que depuis l'espace administrateur.
const PUBLIC_SIGNUP_ROLES = ['client', 'provider'];

exports.register = async (req, res) => {
  try {
    const { email, password, full_name, role } = req.body;
    if (!email || !password) return res.status(400).json({ error: 'Email and password required' });
    const existing = await User.findByEmail(email);
    if (existing) return res.status(409).json({ error: 'Email already registered' });
    const password_hash = await bcrypt.hash(password, 10);
    const safeRole = PUBLIC_SIGNUP_ROLES.includes(role) ? role : 'client';
    const user = await User.create({ email, password_hash, full_name, role: safeRole });

    const company = safeRole === 'client' ? companyPatch(req.body) : {};
    if (Object.values(company).some(Boolean)) {
      // The row is normally created by a trigger on users.
      const client =
        (await Client.findByUserId(user.id)) ||
        (await Client.create({ user_id: user.id, full_name: full_name || null, status: 'active' }));
      await Client.update(client.id, company);
    }

    // Send verification email (non-blocking)
    sendMail({
      to: email,
      subject: 'Vérifiez votre adresse email — By Excellence African Services',
      html: verificationEmail({ full_name, token: user.verification_token }),
    }).catch((err) => console.error('[Mail] verification send failed:', err.message));

    const { verification_token, ...safeUser } = user;
    safeUser.role = roleString(user);
    const token = signToken(safeUser);
    res.status(201).json({ token, user: safeUser });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
};

exports.login = async (req, res) => {
  try {
    const { email, password } = req.body;
    if (!email || !password) return res.status(400).json({ error: 'Email and password required' });
    const user = await User.findByEmail(email);
    if (!user) return res.status(401).json({ error: 'Invalid credentials' });
    const match = await bcrypt.compare(password, user.password_hash);
    if (!match) return res.status(401).json({ error: 'Invalid credentials' });

    // Backfill legacy requests created before account linking:
    // if client_email matches this user and client_id is NULL, attach it now.
    await ServiceRequest.attachClientIdByEmail(user.id, user.email).catch(() => {});

    const client = await Client.findByUserId(user.id);
    const provider = await Provider.findByUserId(user.id);
    const admin = await Admin.findByUserId(user.id);

    // The administrator deactivated this account (client, provider or admin).
    const role = roleString(user);
    const profile = role === 'client' ? client : role === 'provider' ? provider : role === 'admin' ? admin : null;
    if (profile?.status === 'inactive') {
      return res.status(403).json({ error: 'This account is disabled', code: 'ACCOUNT_DISABLED' });
    }

    const safeUser = {
      id: user.id,
      email: user.email,
      full_name: user.full_name,
      role_id: user.role,
      role: roleString(user),
      is_email_verified: !!user.is_email_verified
    };

    if (client) {
      safeUser.client = client;
    }
    if (provider) {
      safeUser.provider = provider;
    }
    if (admin) {
      safeUser.admin = admin;
    }

    const token = signToken(safeUser);
    res.json({ token, user: safeUser });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
};

exports.me = async (req, res) => {
  try {
    const user = await User.findById(req.user.id);
    if (!user) return res.status(404).json({ error: 'User not found' });
    await ServiceRequest.attachClientIdByEmail(user.id, user.email).catch(() => {});
    res.json(await buildMePayload(user));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
};

exports.verifyEmail = async (req, res) => {
  try {
    const { token } = req.query;
    if (!token) return res.status(400).json({ error: 'Token required' });
    const user = await User.findByVerificationToken(token);
    if (!user) return res.status(400).json({ error: 'Invalid or expired verification token' });
    if (user.is_email_verified) return res.json({ message: 'Email already verified' });
    await User.setEmailVerified(user.id);
    res.json({ message: 'Email verified successfully' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
};

exports.resendVerification = async (req, res) => {
  try {
    const { email } = req.body;
    if (!email) return res.status(400).json({ error: 'Email required' });
    const user = await User.findByEmail(email);
    if (!user) return res.json({ message: 'If that email exists, a verification link has been sent.' });
    if (user.is_email_verified) return res.status(400).json({ error: 'Email already verified' });
    const token = await User.setNewVerificationToken(user.id);
    sendMail({
      to: email,
      subject: 'Vérifiez votre adresse email — By Excellence African Services',
      html: verificationEmail({ full_name: user.full_name, token }),
    }).catch((err) => console.error('[Mail] resend failed:', err.message));
    res.json({ message: 'Verification email sent' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
};

exports.forgotPassword = async (req, res) => {
  try {
    const { email } = req.body;
    if (!email) return res.status(400).json({ error: 'Email required' });
    const user = await User.findByEmail(email);
    // Always return success to avoid user enumeration
    if (!user) return res.json({ message: 'If that email exists, a reset link has been sent.' });
    const token = await User.setResetToken(user.id);
    sendMail({
      to: email,
      subject: 'Réinitialisation de mot de passe — By Excellence African Services',
      html: resetPasswordEmail({ full_name: user.full_name, token }),
    }).catch((err) => console.error('[Mail] reset send failed:', err.message));
    res.json({ message: 'If that email exists, a reset link has been sent.' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
};

exports.resetPassword = async (req, res) => {
  try {
    const { token, new_password } = req.body;
    if (!token || !new_password) return res.status(400).json({ error: 'Token and new password required' });
    if (new_password.length < 8) return res.status(400).json({ error: 'Password must be at least 8 characters' });
    const user = await User.findByResetToken(token);
    if (!user) return res.status(400).json({ error: 'Invalid or expired reset token' });
    const hash = await bcrypt.hash(new_password, 10);
    await User.updatePassword(user.id, hash);
    await User.clearResetToken(user.id);
    res.json({ message: 'Password reset successfully' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
};

exports.updateEmailNotifications = async (req, res) => {
  try {
    const partial = req.body?.email_notifications ?? req.body;
    if (!partial || typeof partial !== 'object' || Array.isArray(partial)) {
      return res.status(400).json({ error: 'email_notifications object required' });
    }
    const user = await User.findById(req.user.id);
    if (!user) return res.status(404).json({ error: 'User not found' });
    const merged = mergeEmailPrefs(user.email_notifications, partial);
    await User.updateEmailNotifications(user.id, merged);
    res.json({ email_notifications: merged });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
};

exports.updateInAppNotifications = async (req, res) => {
  try {
    const partial = req.body?.in_app_notifications ?? req.body;
    if (!partial || typeof partial !== 'object' || Array.isArray(partial)) {
      return res.status(400).json({ error: 'in_app_notifications object required' });
    }
    const user = await User.findById(req.user.id);
    if (!user) return res.status(404).json({ error: 'User not found' });
    const merged = mergeInAppPrefs(user.in_app_notifications, partial);
    await User.updateInAppNotifications(user.id, merged);
    res.json({ in_app_notifications: merged });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
};

exports.updateProfile = async (req, res) => {
  try {
    const user = await User.findById(req.user.id);
    if (!user) return res.status(404).json({ error: 'User not found' });

    const full_name =
      req.body?.full_name !== undefined ? String(req.body.full_name || '').trim() : undefined;
    const phone = req.body?.phone !== undefined ? String(req.body.phone || '').trim() : undefined;
    let email = req.body?.email !== undefined ? String(req.body.email || '').trim().toLowerCase() : undefined;

    if (full_name !== undefined && full_name.length < 2) {
      return res.status(400).json({ error: 'full_name too short' });
    }
    if (email !== undefined) {
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        return res.status(400).json({ error: 'Invalid email' });
      }
      if (email !== String(user.email || '').toLowerCase()) {
        const existing = await User.findByEmail(email);
        if (existing && Number(existing.id) !== Number(user.id)) {
          return res.status(409).json({ error: 'Email already registered' });
        }
      } else {
        email = undefined;
      }
    }

    const company = companyPatch(req.body);
    const photo_url = req.body?.photo_url !== undefined ? String(req.body.photo_url || '').trim() : undefined;
    if (photo_url && !isAllowedPhotoUrl(photo_url)) {
      return res.status(400).json({ error: 'Invalid photo_url' });
    }

    const userPatch = {};
    if (full_name !== undefined) userPatch.full_name = full_name;
    if (email !== undefined) userPatch.email = email;
    if (Object.keys(userPatch).length) {
      await User.update(user.id, userPatch);
    }

    const role = roleString(user);
    if (role === 'client') {
      const clientPatch = { ...company };
      if (full_name !== undefined) clientPatch.full_name = full_name;
      if (phone !== undefined) clientPatch.phone = phone || null;
      if (photo_url !== undefined) clientPatch.photo_url = photo_url || null;
      const client = Object.keys(clientPatch).length ? await Client.findByUserId(user.id) : null;
      if (client) await Client.update(client.id, clientPatch);
    }

    const refreshed = await User.findById(user.id);
    res.json(await buildMePayload(refreshed));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
};

exports.changePassword = async (req, res) => {
  try {
    const { current_password, new_password } = req.body;
    if (!current_password || !new_password) return res.status(400).json({ error: 'Both passwords required' });
    const user = await User.findByEmail(req.user.email);
    const match = await bcrypt.compare(current_password, user.password_hash);
    if (!match) return res.status(401).json({ error: 'Current password is incorrect' });
    if (new_password.length < 8) return res.status(400).json({ error: 'Password must be at least 8 characters' });
    const hash = await bcrypt.hash(new_password, 10);
    await User.updatePassword(req.user.id, hash);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
};

/**
 * DELETE /api/auth/account — l'utilisateur ferme son propre compte (mot de passe requis).
 * Les administrateurs ne peuvent pas se supprimer ici ; refusé tant qu'une mission est engagée.
 */
exports.deleteAccount = async (req, res) => {
  try {
    const userId = req.user?.id;
    const role = req.user?.role;
    if (!userId) return res.status(401).json({ error: 'Unauthorized' });
    if (role !== 'client' && role !== 'provider') return res.status(403).json({ error: 'Forbidden' });
    const password = req.body?.password;
    if (typeof password !== 'string' || !password || password.length > 128) return res.status(400).json({ error: 'Password required' });

    const user = await User.findByEmail(req.user.email);
    if (!user || !(await bcrypt.compare(password, user.password_hash))) return res.status(401).json({ error: 'Password is incorrect' });

    const provider = role === 'provider' ? await Provider.findByUserId(userId) : null;
    const open = await accountDeletion.committedMissions({ userId, role, providerId: provider?.id });
    if (open > 0) {
      return res.status(409).json({ error: 'Active missions must be completed or cancelled first', code: 'ACTIVE_MISSIONS' });
    }
    await accountDeletion.anonymize({ userId, role });
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: 'Account deletion failed' });
  }
};
