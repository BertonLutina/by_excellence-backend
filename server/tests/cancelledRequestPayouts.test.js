const test = require('node:test');
const assert = require('node:assert/strict');

// Avant de charger le contrôleur : il capture executeSQL au chargement.
const db = require('../db/db');
let queueSql = '';
db.executeSQL = async (sql) => {
  queueSql = String(sql).replace(/\s+/g, ' ');
  return [];
};

const Payment = require('../models/Payment');
const Offer = require('../models/Offer');
const ServiceRequest = require('../models/ServiceRequest');
const ProviderPayout = require('../models/ProviderPayout');
const controller = require('../controllers/providerPayoutController');

const originals = [
  [Payment, 'findById'],
  [Offer, 'findById'],
  [ServiceRequest, 'findById'],
  [ProviderPayout, 'findByPaymentId'],
  [ProviderPayout, 'findById'],
  [ProviderPayout, 'create'],
  [ProviderPayout, 'update'],
].map(([model, name]) => [model, name, model[name]]);

test.afterEach(() => {
  for (const [model, name, fn] of originals) model[name] = fn;
});

function response() {
  return {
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
}

/** Un paiement encaissé sur une demande annulée ; rend ce qui a été écrit. */
function cancelledSetup(existing = null) {
  const written = [];
  Payment.findById = async () => ({ id: 9, request_id: 3, offer_id: 4, status: 'paid', provider_net_amount: 85 });
  Offer.findById = async () => ({ id: 4, provider_id: 12 });
  ServiceRequest.findById = async () => ({ id: 3, status: 'cancelled' });
  ProviderPayout.findByPaymentId = async () => existing;
  ProviderPayout.findById = async () => existing;
  ProviderPayout.create = async (data) => {
    written.push(data);
    return { id: 41, ...data };
  };
  ProviderPayout.update = async (id, data) => {
    written.push(data);
    return { ...existing, ...data };
  };
  return written;
}

const ADMIN = { id: 1, role: 'admin' };
const order = (status) => ({ id: 41, payment_id: 9, provider_id: 12, amount: 85, currency: 'EUR', status });

test('no payout can be prepared for a cancelled request', async () => {
  const written = cancelledSetup();
  const res = response();
  await controller.create({ body: { payment_id: 9 }, user: ADMIN }, res);
  assert.equal(res.statusCode, 400);
  assert.equal(res.body.code, 'REQUEST_CANCELLED');
  assert.equal(written.length, 0);
});

test('an order prepared before the cancellation is not handed back for transfer', async () => {
  cancelledSetup(order('to_pay'));
  const res = response();
  await controller.create({ body: { payment_id: 9 }, user: ADMIN }, res);
  assert.equal(res.body.code, 'REQUEST_CANCELLED');
});

test('a pending order cannot be marked as transferred once the request is cancelled', async () => {
  const written = cancelledSetup(order('to_pay'));
  const res = response();
  await controller.markPaid({ params: { id: 41 }, user: ADMIN, body: { bank_reference: 'VIR-1' } }, res);
  assert.equal(res.statusCode, 400);
  assert.equal(res.body.code, 'REQUEST_CANCELLED');
  assert.equal(written.length, 0);
});

test('a transfer already sent stays visible after a cancellation', async () => {
  cancelledSetup(order('paid'));
  const res = response();
  await controller.create({ body: { payment_id: 9 }, user: ADMIN }, res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.payout.status, 'paid');
});

test('the queue of transfers to make leaves out cancelled requests', async () => {
  await controller.queue({ user: ADMIN }, response());
  assert.match(queueSql, /sr\.status <> 'cancelled'/);
});
