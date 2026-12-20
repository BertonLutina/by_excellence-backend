'use strict';

/** Chiffrement AES-256-GCM des secrets TOTP (clé = TWO_FACTOR_ENCRYPTION_KEY). Format : iv.tag.données (base64). */

const crypto = require('crypto');
const { TWO_FACTOR_ENCRYPTION_KEY } = require('../../constants/constant');

const keyOf = (raw) => crypto.createHash('sha256').update(String(raw)).digest();

/** La clé est-elle présente et assez longue pour activer la double authentification ? */
const isConfigured = (raw = TWO_FACTOR_ENCRYPTION_KEY) => typeof raw === 'string' && raw.length >= 32;

function encrypt(plain, raw = TWO_FACTOR_ENCRYPTION_KEY) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', keyOf(raw), iv);
  const data = Buffer.concat([cipher.update(String(plain), 'utf8'), cipher.final()]);
  return [iv, cipher.getAuthTag(), data].map((b) => b.toString('base64')).join('.');
}

function decrypt(payload, raw = TWO_FACTOR_ENCRYPTION_KEY) {
  const [iv, tag, data] = String(payload || '').split('.').map((p) => Buffer.from(p, 'base64'));
  const decipher = crypto.createDecipheriv('aes-256-gcm', keyOf(raw), iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
}

module.exports = { encrypt, decrypt, isConfigured };
