'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const jwt = require('jsonwebtoken');
const { JWT_SECRET } = require('../../constants/constant');
const guard = require('../middleware/mobileAdminGuard');

function run(headers) {
  const req = { headers };
  const res = {
    statusCode: 200, body: null,
    status(c) { this.statusCode = c; return this; },
    json(p) { this.body = p; return this; },
  };
  let nexted = false;
  guard(req, res, () => { nexted = true; });
  return { res, nexted };
}

const tokenFor = (role) => jwt.sign({ id: 1, role }, JWT_SECRET || 'test-secret');

test('web : aucune différence, l’admin passe', () => {
  const { nexted } = run({ authorization: `Bearer ${tokenFor('admin')}` });
  assert.equal(nexted, true);
});

test('mobile : un jeton admin déjà émis est refusé', { skip: !JWT_SECRET }, () => {
  const { res, nexted } = run({ 'x-app-client': 'mobile', authorization: `Bearer ${tokenFor('admin')}` });
  assert.equal(nexted, false);
  assert.equal(res.statusCode, 403);
  assert.equal(res.body.code, 'ADMIN_WEB_ONLY');
});

test('mobile : client et prestataire passent', { skip: !JWT_SECRET }, () => {
  for (const role of ['client', 'provider']) {
    assert.equal(run({ 'x-app-client': 'mobile', authorization: `Bearer ${tokenFor(role)}` }).nexted, true, role);
  }
});

test('mobile : la connexion d’un admin ne livre jamais de jeton', () => {
  const { res, nexted } = run({ 'x-app-client': 'mobile' });
  assert.equal(nexted, true);
  res.json({ token: 'secret.jwt', user: { id: 1, role: 'admin' } });
  assert.equal(res.statusCode, 403);
  assert.equal(res.body.token, undefined);
  assert.equal(res.body.code, 'ADMIN_WEB_ONLY');
});

test('mobile : la connexion d’un client reste intacte', () => {
  const { res } = run({ 'x-app-client': 'mobile' });
  res.json({ token: 't', user: { id: 2, role: 'client' } });
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.token, 't');
});
