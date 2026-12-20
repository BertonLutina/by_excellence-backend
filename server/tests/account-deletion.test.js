'use strict';

/**
 * Suppression de compte : mot de passe requis, refus si mission engagée,
 * administrateur exclu, anonymisation (jamais de suppression de lignes financières).
 */

process.env.JWT_SECRET = 'test-secret-for-account-deletion-xxxxxxxx';

const test = require('node:test');
const assert = require('node:assert/strict');
const bcrypt = require('bcryptjs');

const calls = [];
let committed = 0;
const db = require('../db/db');
db.executeSQL = async (sql, params) => {
  calls.push({ sql: String(sql), params });
  if (/COUNT\(\*\)/.test(sql)) return [{ n: committed }];
  return { affectedRows: 1 };
};

const User = require('../models/User');
const Provider = require('../models/Provider');
const hash = bcrypt.hashSync('motdepasse1', 4);
User.findByEmail = async () => ({ id: 5, password_hash: hash });
Provider.findByUserId = async () => ({ id: 9 });

const { deleteAccount } = require('../controllers/authController');

const res = () => { const r = { statusCode: 200, body: undefined }; r.status = (c) => { r.statusCode = c; return r; }; r.json = (b) => { r.body = b; return r; }; return r; };
const run = async (user, body) => { calls.length = 0; const r = res(); await deleteAccount({ user, body }, r); return r; };
const client = { id: 5, role: 'client', email: 'c@example.com' };

test('refuse sans connexion, pour un admin, ou sans mot de passe', async () => {
  assert.equal((await run(undefined, {})).statusCode, 401);
  assert.equal((await run({ id: 1, role: 'admin', email: 'a@x.com' }, { password: 'motdepasse1' })).statusCode, 403);
  assert.equal((await run(client, {})).statusCode, 400);
  assert.equal((await run(client, { password: 'x'.repeat(200) })).statusCode, 400);
  assert.equal(calls.length, 0);
});

test('mauvais mot de passe : 401 et rien n\'est modifié', async () => {
  const r = await run(client, { password: 'incorrect' });
  assert.equal(r.statusCode, 401);
  assert.equal(calls.length, 0);
});

test('mission engagée : 409 ACTIVE_MISSIONS et aucune écriture', async () => {
  committed = 2;
  const r = await run(client, { password: 'motdepasse1' });
  assert.equal(r.statusCode, 409);
  assert.equal(r.body.code, 'ACTIVE_MISSIONS');
  assert.ok(calls.every((c) => /^\s*SELECT/i.test(c.sql)));
  committed = 0;
});

test('client sans mission engagée : anonymisé, aucune ligne financière supprimée', async () => {
  const r = await run(client, { password: 'motdepasse1' });
  assert.equal(r.statusCode, 200);
  const all = calls.map((c) => c.sql).join('\n');
  assert.match(all, /UPDATE users SET email/);
  assert.match(all, /UPDATE clients SET/);
  assert.doesNotMatch(all, /DELETE FROM (payments|offers|service_requests|reviews|users|clients)\b/);
  const userUpdate = calls.find((c) => /UPDATE users/.test(c.sql));
  assert.match(userUpdate.params[0], /@deleted\.invalid$/);
  assert.notEqual(userUpdate.params[1], hash);
});

test('prestataire : profil désactivé, mission engagée refusée', async () => {
  committed = 1;
  assert.equal((await run({ id: 5, role: 'provider', email: 'p@x.com' }, { password: 'motdepasse1' })).statusCode, 409);
  committed = 0;
  const r = await run({ id: 5, role: 'provider', email: 'p@x.com' }, { password: 'motdepasse1' });
  assert.equal(r.statusCode, 200);
  assert.ok(calls.some((c) => /UPDATE providers SET status = 'inactive'/.test(c.sql)));
});
