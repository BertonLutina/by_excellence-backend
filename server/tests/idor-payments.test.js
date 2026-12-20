'use strict';

/**
 * Non-régression IDOR (BEX-103) — un prestataire A ne voit pas l’argent de B.
 *
 * Même harnais que idor-access.test.js : executeSQL intercepté avant le
 * require des contrôleurs, identité posée sur req.user.
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const db = require('../db/db');
const sqlCalls = [];
let sqlHandler = () => [];
db.executeSQL = async (sql, params = []) => {
  const norm = String(sql).replace(/\s+/g, ' ').trim();
  sqlCalls.push({ sql: norm, params });
  return sqlHandler(norm, params);
};

const paymentController = require('../controllers/paymentController');
const payoutController = require('../controllers/providerPayoutController');
const Payment = require('../models/Payment');
const ServiceRequest = require('../models/ServiceRequest');

function createMockRes() {
  return {
    statusCode: 200,
    body: null,
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.body = payload; return this; },
  };
}

function stub(target, overrides) {
  const saved = {};
  for (const k of Object.keys(overrides)) { saved[k] = target[k]; target[k] = overrides[k]; }
  return () => { for (const k of Object.keys(saved)) target[k] = saved[k]; };
}

function withStubs(t, ...pairs) {
  const restores = pairs.map(([obj, ov]) => stub(obj, ov));
  t.after(() => restores.forEach((r) => r()));
}

function routeSql(...routes) {
  sqlHandler = (norm, params) => {
    for (const [needle, val] of routes) {
      if (norm.includes(needle)) return typeof val === 'function' ? val(params, norm) : val;
    }
    return [];
  };
}

test.beforeEach(() => {
  sqlCalls.length = 0;
  sqlHandler = () => [];
});

const providersByUser = (map) => [
  'FROM providers WHERE user_id = ?',
  (p) => (map[Number(p[0])] != null ? [{ id: map[Number(p[0])] }] : []),
];

test('payments GET liste : un prestataire est forcé sur son pid, ?provider_id=<autre> ignoré', async () => {
  routeSql(
    providersByUser({ 7: 3 }),
    ['FROM `payments` p', () => [{ id: 11, request_id: 4, amount: 200 }]],
  );
  const req = { query: { provider_id: '99' }, user: { id: 7, role: 'provider' } };
  const res = createMockRes();

  await paymentController.getAll(req, res);

  assert.equal(res.statusCode, 200);
  const call = sqlCalls.find((c) => c.sql.includes('FROM `payments` p'));
  assert.ok(call, 'la liste des paiements doit être filtrée en SQL');
  assert.equal(call.params.map(String).includes('99'), false, 'le pid usurpé 99 ne doit pas entrer dans le WHERE');
  assert.ok(call.params.map(String).includes('3'), 'la portée est le pid réel du prestataire');
  assert.deepEqual(res.body, [{ id: 11, request_id: 4, amount: 200 }]);
});

test('payments GET liste : un prestataire sans profil provider → liste vide, sans requête payments', async () => {
  routeSql(providersByUser({}));
  const req = { query: {}, user: { id: 7, role: 'provider' } };
  const res = createMockRes();

  await paymentController.getAll(req, res);

  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body, []);
  assert.equal(sqlCalls.some((c) => c.sql.includes('FROM `payments` p')), false);
});

test('payments GET /:id : le prestataire A ne lit pas le paiement du prestataire B → 403', async (t) => {
  routeSql(providersByUser({ 77: 5 }));
  withStubs(
    t,
    [Payment, { findById: async () => ({ id: 11, request_id: 4, amount: 200 }) }],
    [ServiceRequest, { findById: async () => ({ id: 4, provider_id: 3 }) }],
  );
  const req = { params: { id: 11 }, user: { id: 77, role: 'provider' } };
  const res = createMockRes();

  await paymentController.getOne(req, res);

  assert.equal(res.statusCode, 403);
});

test('payments GET /:id : le prestataire assigné lit son paiement → 200', async (t) => {
  routeSql(providersByUser({ 7: 3 }));
  withStubs(
    t,
    [Payment, { findById: async () => ({ id: 11, request_id: 4, amount: 200 }) }],
    [ServiceRequest, { findById: async () => ({ id: 4, provider_id: 3 }) }],
  );
  const req = { params: { id: 11 }, user: { id: 7, role: 'provider' } };
  const res = createMockRes();

  await paymentController.getOne(req, res);

  assert.equal(res.statusCode, 200);
  assert.equal(res.body.id, 11);
});

test('payments PUT /:id : un prestataire ne peut pas marquer un paiement payé → 403', async (t) => {
  let updated = false;
  withStubs(t, [Payment, {
    findById: async () => ({ id: 11, request_id: 4, status: 'pending' }),
    update: async () => { updated = true; return { id: 11, status: 'paid' }; },
  }]);
  const req = { params: { id: 11 }, body: { status: 'paid' }, user: { id: 7, role: 'provider' } };
  const res = createMockRes();

  await paymentController.update(req, res);

  assert.equal(res.statusCode, 403);
  assert.equal(updated, false);
});

test('payments DELETE /:id : un prestataire ne peut pas supprimer un paiement → 403', async (t) => {
  let removed = false;
  withStubs(t, [Payment, { delete: async () => { removed = true; } }]);
  const req = { params: { id: 11 }, user: { id: 7, role: 'provider' } };
  const res = createMockRes();

  await paymentController.remove(req, res);

  assert.equal(res.statusCode, 403);
  assert.equal(removed, false);
});

test('provider payouts GET mine : le prestataire A ne voit que ses virements, pid B ignoré', async () => {
  routeSql(
    providersByUser({ 7: 3 }),
    ['FROM payments p', () => [{
      payment_id: 11,
      request_id: 4,
      payment_type: 'deposit',
      provider_net_amount: 80,
      payout_status: null,
      payout_amount: null,
      currency: 'EUR',
      production: 1,
    }]],
  );
  const req = { query: { provider_id: '99' }, user: { id: 7, role: 'provider' } };
  const res = createMockRes();

  await payoutController.mine(req, res);

  assert.equal(res.statusCode, 200);
  const call = sqlCalls.find((c) => c.sql.includes('FROM payments p'));
  assert.ok(call, 'la liste des virements doit être filtrée en SQL');
  assert.equal(call.params.map(String).includes('99'), false);
  assert.deepEqual(call.params.map(String), ['3']);
  assert.equal(res.body.items.length, 1);
  assert.equal(res.body.items[0].payment_id, 11);
});
