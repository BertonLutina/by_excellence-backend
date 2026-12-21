const test = require('node:test');
const assert = require('node:assert/strict');

// executeSQL est destructuré au require : on patche db avant de charger le contrôleur.
const db = require('../db/db');
const sqlCalls = [];
db.executeSQL = async (sql, params) => {
  sqlCalls.push({ sql, params });
  if (/FROM users/i.test(sql)) {
    return [
      { id: 10, email: 'login@exemple.com', is_email_verified: 1 },
      { id: 11, email: 'autre@exemple.com', is_email_verified: 0 },
    ];
  }
  return [];
};

const controller = require('../controllers/providerController');
const Provider = require('../models/Provider');

function createMockRes() {
  return {
    statusCode: 200,
    body: null,
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.body = payload; return this; },
  };
}

test('admin list exposes contact_email, falling back to the login email', async () => {
  const originalFindAll = Provider.findAll;
  Provider.findAll = async () => [
    { id: 1, user_id: 10, contact_email: null },
    { id: 2, user_id: 11, contact_email: 'contact@exemple.com' },
  ];
  const res = createMockRes();
  await controller.getAll({ query: {}, user: { id: 1, role: 'admin' } }, res);
  Provider.findAll = originalFindAll;

  assert.equal(res.statusCode, 200);
  assert.equal(res.body[0].email, 'login@exemple.com');
  assert.equal(res.body[0].login_email, 'login@exemple.com');
  assert.equal(res.body[1].email, 'contact@exemple.com');
  assert.equal(res.body[1].login_email, 'autre@exemple.com');
});

test('public list never leaks contact_email nor login emails', async () => {
  const originalFindAll = Provider.findAll;
  Provider.findAll = async () => [{ id: 1, user_id: 10, contact_email: 'prive@exemple.com', phone: '+32' }];
  const res = createMockRes();
  await controller.getAll({ query: {} }, res);
  Provider.findAll = originalFindAll;

  assert.equal(res.body[0].contact_email, undefined);
  assert.equal(res.body[0].email, undefined);
});

test('update rejects an invalid contact_email and normalises a valid one', async () => {
  const origFind = Provider.findById;
  const origUpdate = Provider.update;
  Provider.findById = async () => ({ id: 5, user_id: 7, status: 'active' });
  let saved = null;
  Provider.update = async (_id, data) => { saved = data; return { id: 5, ...data }; };

  const bad = createMockRes();
  await controller.update({ params: { id: 5 }, user: { id: 7, role: 'provider' }, body: { contact_email: 'pas-un-email' } }, bad);
  assert.equal(bad.statusCode, 400);

  const ok = createMockRes();
  await controller.update({ params: { id: 5 }, user: { id: 7, role: 'provider' }, body: { contact_email: '  Pro@Exemple.COM ' } }, ok);
  assert.equal(ok.statusCode, 200);
  assert.equal(saved.contact_email, 'pro@exemple.com');

  const cleared = createMockRes();
  await controller.update({ params: { id: 5 }, user: { id: 7, role: 'provider' }, body: { contact_email: '' } }, cleared);
  assert.equal(saved.contact_email, null);

  Provider.findById = origFind;
  Provider.update = origUpdate;
});
