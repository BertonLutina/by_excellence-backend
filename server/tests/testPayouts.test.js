const test = require('node:test');
const assert = require('node:assert/strict');

// Avant de charger les modèles : BaseModel capture executeSQL au chargement.
const db = require('../db/db');
const calls = [];
db.executeSQL = async (sql) => {
  calls.push(String(sql).replace(/\s+/g, ' '));
  return [];
};
const notifications = require('../services/notificationService');
notifications.notifyPayoutSent = async () => {};

const Payment = require('../models/Payment');
const ServiceRequest = require('../models/ServiceRequest');
const ProviderPayout = require('../models/ProviderPayout');
const { PAYMENT_PRODUCTION } = require('../../constants/paymentMode');
const payouts = require('../controllers/providerPayoutController');

const res = () => ({
  statusCode: 200, body: null,
  status(code) { this.statusCode = code; return this; },
  json(payload) { this.body = payload; return this; },
});

const paid = (over) => ({ id: 8, request_id: 5, status: 'paid', production: 0, escrow_status: null, ...over });

test('en mode test, un paiement de test peut être viré ; en production, jamais', () => {
  assert.equal(payouts.payoutBlock(paid(), 0), null);
  assert.equal(payouts.payoutBlock(paid(), 1).code, 'PAYMENT_IS_TEST');
});

test('les autres blocages valent aussi pour un virement d’essai', () => {
  assert.equal(payouts.payoutBlock(paid({ escrow_status: 'held' }), 0).code, 'ESCROW_HELD');
  assert.equal(payouts.payoutBlock(paid({ status: 'pending' }), 0).code, 'PAYMENT_NOT_PAID');
});

test('un paiement réel reste virable dans les deux modes', () => {
  for (const mode of [0, 1]) assert.equal(payouts.payoutBlock(paid({ production: 1 }), mode), null);
});

async function markPaid(payment, body) {
  let written = null;
  ProviderPayout.findById = async () => ({ id: 3, payment_id: 8, provider_id: 2, amount: 293.25, status: 'to_pay' });
  ProviderPayout.update = async (id, data) => { written = data; return { id: 3, payment_id: 8, ...data }; };
  Payment.findById = async () => payment;
  ServiceRequest.findById = async () => ({ id: 5, status: 'deposit_paid' });
  const out = res();
  await payouts.markPaid({ params: { id: 3 }, body, user: { id: 1 } }, out);
  return { out, written };
}

test('le virement d’essai se confirme sans référence bancaire et s’en donne une', { skip: PAYMENT_PRODUCTION === 1 }, async () => {
  const { out, written } = await markPaid(paid(), {});
  assert.equal(out.statusCode, 200);
  assert.equal(written.status, 'paid');
  assert.equal(written.bank_reference, 'TEST-3');
});

test('un vrai virement exige toujours la référence bancaire', async () => {
  const { out, written } = await markPaid(paid({ production: 1 }), {});
  assert.equal(out.body.code, 'BANK_REFERENCE_REQUIRED');
  assert.equal(written, null);
});

test('en mode test, la file et le prestataire voient les paiements de test', { skip: PAYMENT_PRODUCTION === 1 }, async () => {
  calls.length = 0;
  await payouts.queue({ user: { id: 1 } }, res());
  assert.doesNotMatch(calls[0], /p\.production = 1/);
  assert.match(calls[0], /p\.production,/);
});

test('l’historique se lit sans filtre', async () => {
  calls.length = 0;
  const out = res();
  await payouts.list({ query: { limit: '200' } }, out);
  assert.equal(out.statusCode, 200);
  assert.deepEqual(out.body.payouts, []);
  assert.match(calls[0], /FROM provider_payouts/);
});
