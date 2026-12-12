const test = require('node:test');
const assert = require('node:assert/strict');

// Avant de charger le contrôleur : entityAccess capture executeSQL au chargement.
// Demande 3 → client 7 ; demande 4 → ancienne ligne où client_id est clients.id (20 → users.id 8).
const db = require('../db/db');
db.executeSQL = async (sql, params = []) => {
  const query = String(sql).replace(/\s+/g, ' ');
  if (query.includes('FROM service_requests')) return [{ client_id: Number(params[0]) === 4 ? 20 : 7 }];
  if (query.includes('FROM clients')) return Number(params[0]) === 20 ? [{ user_id: 8 }] : [];
  return [];
};

const Payment = require('../models/Payment');
const ServiceRequest = require('../models/ServiceRequest');
const functions = require('../controllers/functionsController');

const originals = { paymentFindById: Payment.findById, requestFindById: ServiceRequest.findById };

test.afterEach(() => {
  Payment.findById = originals.paymentFindById;
  ServiceRequest.findById = originals.requestFindById;
});

/** Lance le paiement. La demande est annulée : un appelant autorisé s'arrête là, sans Stripe. */
async function checkout(user, requestId = 3) {
  Payment.findById = async () => ({ id: 11, request_id: requestId, type: 'deposit', status: 'pending', amount: 100 });
  ServiceRequest.findById = async () => ({ id: requestId, status: 'cancelled' });
  const res = {
    statusCode: 200,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    },
  };
  await functions.invoke(
    { body: { name: 'createStripePayment', params: { payment_id: 11 } }, user, headers: {} },
    res
  );
  return res;
}

test('another client cannot start the checkout of this payment', async () => {
  const res = await checkout({ id: 9, role: 'client' });
  assert.equal(res.statusCode, 403);
});

test('a provider cannot start the checkout of a client payment', async () => {
  const res = await checkout({ id: 5, role: 'provider' });
  assert.equal(res.statusCode, 403);
});

test('the client of the request passes the ownership check', async () => {
  const res = await checkout({ id: 7, role: 'client' });
  assert.equal(res.body.code, 'REQUEST_CANCELLED');
});

test('a legacy request still belongs to its client', async () => {
  const res = await checkout({ id: 8, role: 'client' }, 4);
  assert.equal(res.body.code, 'REQUEST_CANCELLED');
});

test('an admin passes the ownership check', async () => {
  const res = await checkout({ id: 1, role: 'admin' });
  assert.equal(res.body.code, 'REQUEST_CANCELLED');
});
