'use strict';

/**
 * Double authentification admin : TOTP (vecteur RFC 6238), chiffrement du secret,
 * connexion en deux temps, jeton provisoire inutilisable ailleurs, verrou après 5 échecs.
 */

process.env.JWT_SECRET = 'test-secret-for-two-factor-xxxxxxxxxxxxxxxx';
process.env.TWO_FACTOR_ENCRYPTION_KEY = 'k'.repeat(40);

const test = require('node:test');
const assert = require('node:assert/strict');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');

const totp = require('../utils/totp');
const cipher = require('../utils/twoFactorCrypto');

/* ---- base de données simulée : une seule ligne admins ---- */
const row = { two_factor_secret: null, two_factor_enabled: 0, two_factor_backup_codes: null, two_factor_last_step: null };
const db = require('../db/db');
db.executeSQL = async (sql, params) => {
  if (/^SELECT two_factor_secret/.test(sql)) return [{ ...row }];
  if (/SET two_factor_secret = \?, two_factor_enabled = 0/.test(sql)) { Object.assign(row, { two_factor_secret: params[0], two_factor_enabled: 0, two_factor_backup_codes: null, two_factor_last_step: null }); return {}; }
  if (/SET two_factor_enabled = 1/.test(sql)) { Object.assign(row, { two_factor_enabled: 1, two_factor_backup_codes: params[0], two_factor_last_step: params[1] }); return {}; }
  if (/SET two_factor_last_step = \?/.test(sql)) { row.two_factor_last_step = params[0]; return {}; }
  if (/SET two_factor_backup_codes = \?/.test(sql)) { row.two_factor_backup_codes = params[0]; return {}; }
  return [];
};

const User = require('../models/User');
const Admin = require('../models/Admin');
const Client = require('../models/Client');
const Provider = require('../models/Provider');
const ServiceRequest = require('../models/ServiceRequest');
const hash = bcrypt.hashSync('motdepasse1', 4);
const adminUser = { id: 3, email: 'admin@example.com', full_name: 'Admin', role: 3, password_hash: hash };
User.findByEmail = async () => adminUser;
User.findById = async () => adminUser;
Admin.findByUserId = async () => ({ id: 1, user_id: 3, status: 'active' });
Client.findByUserId = async () => null;
Provider.findByUserId = async () => null;
ServiceRequest.attachClientIdByEmail = async () => {};

const mailer = require('../utils/mailer');
let sent = [];
mailer.isMailConfigured = () => true;
mailer.sendMail = async (m) => { sent.push(m); };
const lastCode = () => (sent[sent.length - 1].html.match(/>(\d{6})</) || [])[1];

const auth = require('../controllers/authController');
const { authenticate } = require('../middleware/auth');

const mkRes = () => { const r = { statusCode: 200, body: undefined }; r.status = (c) => { r.statusCode = c; return r; }; r.json = (b) => { r.body = b; return r; }; return r; };
const call = async (fn, body) => { const r = mkRes(); await fn({ body }, r); return r; };

test('TOTP : vecteur RFC 6238, fenêtre ±1 pas, rejeu refusé', () => {
  const s = totp.base32Encode(Buffer.from('12345678901234567890'));
  assert.equal(totp.codeAt(s, 1), '287082');
  const now = 59_000;
  assert.equal(totp.verifyCode(s, '287082', { nowMs: now }), 1);
  assert.equal(totp.verifyCode(s, '287082', { nowMs: now, lastStep: 1 }), null, 'même pas = rejeu');
  assert.equal(totp.verifyCode(s, '000000', { nowMs: now }), null);
  assert.equal(totp.verifyCode(s, 'abcdef', { nowMs: now }), null);
  assert.equal(totp.verifyCode(s, '287082', { nowMs: 59_000 + 120_000 }), null, 'trop ancien');
});

test('chiffrement : aller-retour, clé fausse refusée, jamais en clair', () => {
  const enc = cipher.encrypt('SECRET123', 'k'.repeat(40));
  assert.ok(!enc.includes('SECRET123'));
  assert.equal(cipher.decrypt(enc, 'k'.repeat(40)), 'SECRET123');
  assert.throws(() => cipher.decrypt(enc, 'z'.repeat(40)));
  assert.equal(cipher.isConfigured('court'), false);
  assert.equal(cipher.isConfigured('k'.repeat(32)), true);
});

test('connexion admin : le mot de passe seul ne donne aucun jeton de session ; un code part par e-mail', async () => {
  sent = [];
  const r = await call(auth.login, { email: 'admin@example.com', password: 'motdepasse1' });
  assert.equal(r.body.token, undefined);
  assert.equal(r.body.requires_2fa, true);
  assert.equal(r.body.method, 'email');
  assert.ok(r.body.challenge_token);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to, 'admin@example.com');
  assert.match(lastCode(), /^\d{6}$/);
  assert.ok(!JSON.stringify(r.body).includes(lastCode()), 'le code ne figure pas dans la réponse');
});

test('le jeton provisoire n’ouvre aucune route protégée', async () => {
  const { challenge_token } = (await call(auth.login, { email: 'admin@example.com', password: 'motdepasse1' })).body;
  const res = mkRes();
  let passed = false;
  await authenticate({ headers: { authorization: `Bearer ${challenge_token}` } }, res, () => { passed = true; });
  assert.equal(passed, false);
  assert.equal(res.statusCode, 401);
});

test('code par e-mail : faux refusé, bon accepté une seule fois, envoi impossible = pas de session', async () => {
  require('../services/twoFactorService').clearFailures(3);
  sent = [];
  const { challenge_token } = (await call(auth.login, { email: 'admin@example.com', password: 'motdepasse1' })).body;
  const code = lastCode();
  assert.equal((await call(auth.twoFactorVerify, { challenge_token, code: '000000' })).statusCode, 401);
  const ok = await call(auth.twoFactorVerify, { challenge_token, code });
  assert.equal(ok.statusCode, 200);
  assert.ok(ok.body.token);
  assert.equal((await call(auth.twoFactorVerify, { challenge_token, code })).statusCode, 401, 'un code ne sert qu’une fois');

  // Un code ne sert pas pour un autre compte.
  const other = require('../services/adminLoginCode').digest(99, code);
  assert.notEqual(other, jwt.decode(challenge_token).ch);

  // Si l'e-mail ne part pas, aucune session n'est ouverte.
  const prev = mailer.sendMail;
  mailer.sendMail = async () => { throw new Error('smtp down'); };
  const down = await call(auth.login, { email: 'admin@example.com', password: 'motdepasse1' });
  mailer.sendMail = prev;
  assert.equal(down.statusCode, 503);
  assert.equal(down.body.token, undefined);
});

test('5 échecs : compte verrouillé', async () => {
  require('../services/twoFactorService').clearFailures(3); // isole des échecs des tests précédents
  const { challenge_token } = (await call(auth.login, { email: 'admin@example.com', password: 'motdepasse1' })).body;
  for (let i = 0; i < 5; i += 1) assert.equal((await call(auth.twoFactorVerify, { challenge_token, code: '111111' })).statusCode, 401);
  const r = await call(auth.twoFactorVerify, { challenge_token, code: '111111' });
  assert.equal(r.statusCode, 429);
  assert.equal(r.body.code, 'TWO_FACTOR_LOCKED');
});

test('jeton provisoire falsifié ou expiré : refusé', async () => {
  const forged = jwt.sign({ id: 3, purpose: 'admin-2fa' }, 'autre-secret-xxxxxxxxxxxxxxxxxxxxxxxx', { expiresIn: '5m' });
  assert.equal((await call(auth.twoFactorVerify, { challenge_token: forged, code: '123456' })).statusCode, 401);
  const wrongPurpose = jwt.sign({ id: 3 }, process.env.JWT_SECRET, { expiresIn: '5m' });
  assert.equal((await call(auth.twoFactorVerify, { challenge_token: wrongPurpose, code: '123456' })).statusCode, 401);
});
