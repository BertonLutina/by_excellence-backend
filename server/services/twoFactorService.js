'use strict';

/**
 * Double authentification des administrateurs (TOTP).
 * Le secret et les codes de secours vivent dans `admins` mais ne passent jamais par le modèle Admin
 * (sinon ils partiraient dans la réponse de connexion).
 */

const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const db = require('../db/db');
const totp = require('../utils/totp');
const cipher = require('../utils/twoFactorCrypto');

const MAX_FAILURES = 5;
const LOCK_MS = 15 * 60 * 1000;
const failures = new Map(); // userId -> { count, until }

const one = (r) => (Array.isArray(r) ? r[0] : r);

/** Verrou par compte : 5 échecs → 15 minutes. Se cumule avec la limite par IP de la route. */
function lockState(userId, now = Date.now()) {
  const f = failures.get(Number(userId));
  if (f && f.until && f.until > now) return { locked: true, retryAfterSec: Math.ceil((f.until - now) / 1000) };
  return { locked: false };
}
function recordFailure(userId, now = Date.now()) {
  const id = Number(userId);
  const f = failures.get(id) || { count: 0, until: 0 };
  f.count = f.until && f.until <= now ? 1 : f.count + 1;
  if (f.count >= MAX_FAILURES) { f.until = now + LOCK_MS; f.count = 0; }
  failures.set(id, f);
}
const clearFailures = (userId) => failures.delete(Number(userId));

async function getRow(userId) {
  return one(await db.executeSQL('SELECT two_factor_secret, two_factor_enabled, two_factor_backup_codes, two_factor_last_step FROM admins WHERE user_id = ? LIMIT 1', [userId]));
}

const isEnabled = async (userId) => Number((await getRow(userId))?.two_factor_enabled) === 1;

/** Prépare l'activation : nouveau secret chiffré, pas encore actif tant qu'un code valide n'a pas été saisi. */
async function beginSetup(userId, email) {
  const secret = totp.generateSecret();
  await db.executeSQL('UPDATE admins SET two_factor_secret = ?, two_factor_enabled = 0, two_factor_backup_codes = NULL, two_factor_last_step = NULL WHERE user_id = ?', [cipher.encrypt(secret), userId]);
  return { secret, otpauth_url: totp.otpauthUrl({ secret, account: email }) };
}

function newBackupCodes(n = 8) {
  return Array.from({ length: n }, () => crypto.randomBytes(5).toString('hex').toUpperCase().replace(/(.{5})(.{5})/, '$1-$2'));
}

/** Valide le premier code, active la double authentification et renvoie les codes de secours (affichés une seule fois). */
async function confirmSetup(userId, code) {
  const row = await getRow(userId);
  if (!row?.two_factor_secret || Number(row.two_factor_enabled) === 1) return { ok: false, reason: 'no_setup' };
  const step = totp.verifyCode(cipher.decrypt(row.two_factor_secret), code);
  if (step == null) return { ok: false, reason: 'bad_code' };
  const codes = newBackupCodes();
  const hashes = await Promise.all(codes.map((c) => bcrypt.hash(c, 8)));
  await db.executeSQL('UPDATE admins SET two_factor_enabled = 1, two_factor_backup_codes = ?, two_factor_last_step = ? WHERE user_id = ?', [JSON.stringify(hashes), step, userId]);
  return { ok: true, backupCodes: codes };
}

/** Code à 6 chiffres (usage unique par pas) ou code de secours (consommé). */
async function verifyLogin(userId, input) {
  const row = await getRow(userId);
  if (!row?.two_factor_secret || Number(row.two_factor_enabled) !== 1) return { ok: false, reason: 'not_enabled' };
  const raw = String(input || '').trim();
  if (/^\d{3}\s?\d{3}$/.test(raw)) {
    const step = totp.verifyCode(cipher.decrypt(row.two_factor_secret), raw, { lastStep: row.two_factor_last_step });
    if (step == null) return { ok: false, reason: 'bad_code' };
    await db.executeSQL('UPDATE admins SET two_factor_last_step = ? WHERE user_id = ?', [step, userId]);
    return { ok: true, method: 'totp' };
  }
  let hashes = [];
  try { hashes = JSON.parse(row.two_factor_backup_codes || '[]'); } catch { hashes = []; }
  const norm = raw.toUpperCase();
  for (let i = 0; i < hashes.length; i += 1) {
    if (await bcrypt.compare(norm, hashes[i])) {
      hashes.splice(i, 1);
      await db.executeSQL('UPDATE admins SET two_factor_backup_codes = ? WHERE user_id = ?', [JSON.stringify(hashes), userId]);
      return { ok: true, method: 'backup', remaining: hashes.length };
    }
  }
  return { ok: false, reason: 'bad_code' };
}

module.exports = { lockState, recordFailure, clearFailures, isEnabled, beginSetup, confirmSetup, verifyLogin, MAX_FAILURES };
