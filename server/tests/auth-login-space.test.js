'use strict';

/** Chaque espace (client, prestataire, admin) n'accepte que ses propres comptes. */

process.env.JWT_SECRET = 'test-secret-for-login-space';

const test = require('node:test');
const assert = require('node:assert/strict');
const bcrypt = require('bcryptjs');

const User = require('../models/User');
const Client = require('../models/Client');
const Provider = require('../models/Provider');
const Admin = require('../models/Admin');
const ServiceRequest = require('../models/ServiceRequest');
const adminLoginCode = require('../services/adminLoginCode');

const hash = bcrypt.hashSync('motdepasse1', 4);
const ROLE_IDS = { client: 1, provider: 2, admin: 3 };
let issued = 0;
ServiceRequest.attachClientIdByEmail = async () => {};
Client.findByUserId = async () => null;
Provider.findByUserId = async () => null;
Admin.findByUserId = async () => null;
adminLoginCode.issue = async () => { issued += 1; return 'challenge'; };

const { login } = require('../controllers/authController');

const createMockRes = () => {
  const res = { statusCode: 200, body: undefined };
  res.status = (c) => { res.statusCode = c; return res; };
  res.json = (p) => { res.body = p; return res; };
  return res;
};

async function tryLogin(accountRole, space, password = 'motdepasse1') {
  User.findByEmail = async () => ({ id: 1, email: 'a@b.c', full_name: 'A', role: ROLE_IDS[accountRole], password_hash: hash });
  const res = createMockRes();
  await login({ body: { email: 'a@b.c', password, space } }, res);
  return res;
}

for (const account of Object.keys(ROLE_IDS)) {
  for (const space of Object.keys(ROLE_IDS)) {
    if (account === space) continue;
    test(`compte ${account} sur la page ${space} : refusé (WRONG_SPACE)`, async () => {
      issued = 0;
      const res = await tryLogin(account, space);
      assert.equal(res.statusCode, 403);
      assert.equal(res.body.code, 'WRONG_SPACE');
      assert.equal(res.body.role, account);
      assert.equal(res.body.token, undefined);
      assert.equal(issued, 0, 'aucun code 2FA ne part');
    });
  }
}

test('client sur la page client : connecté', async () => {
  const res = await tryLogin('client', 'client');
  assert.equal(res.statusCode, 200);
  assert.ok(res.body.token);
});

test('prestataire sur la page prestataire : connecté', async () => {
  const res = await tryLogin('provider', 'provider');
  assert.ok(res.body.token);
});

test('admin sur la page admin : passe au code 2FA', async () => {
  const res = await tryLogin('admin', 'admin');
  assert.equal(res.body.requires_2fa, true);
});

test('mauvais mot de passe : 401, le rôle n\'est pas révélé', async () => {
  const res = await tryLogin('admin', 'client', 'faux');
  assert.equal(res.statusCode, 401);
  assert.equal(res.body.role, undefined);
});
