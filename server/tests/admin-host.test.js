'use strict';

/** Espace admin sur son propre domaine (ADMIN_HOST). */
process.env.JWT_SECRET = 'test-secret-for-admin-host-test-0123456789';
process.env.ADMIN_HOST = 'admin.example.test';

const test = require('node:test');
const assert = require('node:assert/strict');
const bcrypt = require('bcryptjs');

const { loginAllowedOnHost } = require('../utils/adminHost');

test('sans ADMIN_HOST : aucune restriction', () => {
  for (const role of ['admin', 'client', 'provider']) {
    assert.equal(loginAllowedOnHost({ adminHost: '', requestHost: 'byexcellence-as.com', role }), true);
  }
});

test('avec ADMIN_HOST : admin seulement sur ce domaine, les autres jamais dessus', () => {
  const adminHost = 'admin.example.test';
  assert.equal(loginAllowedOnHost({ adminHost, requestHost: 'admin.example.test', role: 'admin' }), true);
  assert.equal(loginAllowedOnHost({ adminHost, requestHost: 'ADMIN.example.test:443', role: 'admin' }), true);
  assert.equal(loginAllowedOnHost({ adminHost, requestHost: 'example.test', role: 'admin' }), false);
  assert.equal(loginAllowedOnHost({ adminHost, requestHost: 'admin.example.test', role: 'client' }), false);
  assert.equal(loginAllowedOnHost({ adminHost, requestHost: 'admin.example.test', role: 'provider' }), false);
  assert.equal(loginAllowedOnHost({ adminHost, requestHost: 'example.test', role: 'client' }), true);
  assert.equal(loginAllowedOnHost({ adminHost, requestHost: 'admin.example.test.evil.com', role: 'admin' }), false);
});

const User = require('../models/User');
const Client = require('../models/Client');
const Provider = require('../models/Provider');
const Admin = require('../models/Admin');
const ServiceRequest = require('../models/ServiceRequest');
const hash = bcrypt.hashSync('motdepasse1', 4);
let current;
User.findByEmail = async () => current;
Client.findByUserId = async () => null;
Provider.findByUserId = async () => null;
Admin.findByUserId = async () => ({ id: 1, status: 'active' });
ServiceRequest.attachClientIdByEmail = async () => {};

const { login } = require('../controllers/authController');
const mkRes = () => {
  const res = { statusCode: 200, body: undefined };
  res.status = (c) => { res.statusCode = c; return res; };
  res.json = (p) => { res.body = p; return res; };
  return res;
};
const attempt = async (roleId, hostname) => {
  current = { id: 9, email: 'x@example.com', password_hash: hash, role: roleId, full_name: 'X' };
  const res = mkRes();
  await login({ body: { email: 'x@example.com', password: 'motdepasse1' }, hostname }, res);
  return res;
};

test('login admin sur le site public : refusé comme un mauvais mot de passe', async () => {
  const res = await attempt(3, 'example.test');
  assert.equal(res.statusCode, 401);
  assert.equal(res.body.error, 'Invalid credentials');
  assert.equal(res.body.token, undefined);
});

test('login client sur le domaine admin : refusé', async () => {
  const res = await attempt(1, 'admin.example.test');
  assert.equal(res.statusCode, 401);
});

test('login client sur le site public : accepté', async () => {
  const res = await attempt(1, 'example.test');
  assert.equal(res.statusCode, 200);
  assert.ok(res.body.token);
});

test('login admin sur le domaine admin : passe l\'étape du domaine', async () => {
  const res = await attempt(3, 'admin.example.test');
  assert.notEqual(res.statusCode, 401);
});

const db = require('../db/db');
db.executeSQL = async () => [{ status: 'active' }];
const { authenticate, optionalAuth } = require('../middleware/auth');
const jwt = require('jsonwebtoken');
const bearer = (role) => `Bearer ${jwt.sign({ id: 9, role }, process.env.JWT_SECRET)}`;
const run = async (fn, role, hostname) => {
  const res = mkRes();
  let nexted = false;
  const req = { headers: { authorization: bearer(role) }, hostname };
  await fn(req, res, () => { nexted = true; });
  return { res, nexted, req };
};

test('authenticate : jeton admin refusé (403 WRONG_HOST) sur le site public', async () => {
  const { res, nexted } = await run(authenticate, 'admin', 'example.test');
  assert.equal(nexted, false);
  assert.equal(res.statusCode, 403);
  assert.equal(res.body.code, 'WRONG_HOST');
});

test('authenticate : jeton client refusé sur le domaine admin', async () => {
  const { res, nexted } = await run(authenticate, 'client', 'admin.example.test');
  assert.equal(nexted, false);
  assert.equal(res.statusCode, 403);
});

test('authenticate : client sur site public passe', async () => {
  const { nexted } = await run(authenticate, 'client', 'example.test');
  assert.equal(nexted, true);
});

test('optionalAuth : jeton admin ignoré (anonyme) sur le site public', async () => {
  const { nexted, req } = await run(optionalAuth, 'admin', 'example.test');
  assert.equal(nexted, true);
  assert.equal(req.user, null);
});
