const test = require('node:test');
const assert = require('node:assert/strict');

// Avant de charger les modèles : BaseModel capture executeSQL au chargement.
const db = require('../db/db');
const calls = [];
db.executeSQL = async (sql, values) => {
  const query = String(sql).replace(/\s+/g, ' ');
  calls.push({ query, values });
  if (query.startsWith('INSERT')) return { insertId: 1 };
  if (query.includes('FROM payments p')) return [];
  return [];
};

const { PAYMENT_PRODUCTION, productionFlag } = require('../../constants/paymentMode');
const Payment = require('../models/Payment');
const { payoutBlock } = require('../controllers/providerPayoutController');
const payouts = require('../controllers/providerPayoutController');
const { getPublicConfig } = require('../controllers/publicConfigController');
const { isTestPayment, paidAsProduction } = require('../utils/paymentTestMode');

const res = () => ({ body: null, status() { return this; }, json(payload) { this.body = payload; return this; } });

test('le paramètre vaut 0 (test) ou 1 (production) ; toute autre valeur reste en production', () => {
  assert.ok([0, 1].includes(PAYMENT_PRODUCTION));
  assert.equal(productionFlag(0), 0);
  assert.equal(productionFlag(1), 1);
  assert.equal(productionFlag(undefined), 1);
  assert.equal(productionFlag('oui'), 1);
});

test('un paiement créé porte le mode courant', async () => {
  calls.length = 0;
  await Payment.create({ request_id: 5, offer_id: 5, type: 'deposit', amount: 345, status: 'pending' });
  const insert = calls.find((c) => c.query.startsWith('INSERT'));
  const columns = insert.query.match(/\(([^)]*)\) VALUES/)[1].split(', ').map((c) => c.replace(/`/g, ''));
  assert.equal(insert.values[columns.indexOf('production')], PAYMENT_PRODUCTION);
});

test('une mise à jour ne change pas la marque du paiement', async () => {
  calls.length = 0;
  await Payment.update(1, { status: 'pending' });
  const update = calls.find((c) => c.query.startsWith('UPDATE'));
  assert.doesNotMatch(update.query, /production/);
});

test('payé sans Stripe = test ; payé par webhook Stripe = production', () => {
  assert.equal(paidAsProduction({ test: true }), 0);
  assert.equal(paidAsProduction({ fromWebhook: true }), 1);
  assert.equal(paidAsProduction({}), PAYMENT_PRODUCTION);
});

test('un paiement de test ne donne jamais lieu à un virement', async () => {
  assert.equal(isTestPayment({ production: 0 }), true);
  assert.equal(isTestPayment({ production: 1 }), false);
  assert.equal(isTestPayment({}), false);
  assert.equal(payoutBlock({ status: 'paid', production: 0 }).code, 'PAYMENT_IS_TEST');

  calls.length = 0;
  await payouts.queue({ user: { id: 1, role: 'admin' } }, res());
  assert.match(calls[0].query, /p\.production = 1/);
});

test('le site peut savoir dans quel mode il est', () => {
  const out = res();
  getPublicConfig({}, out);
  assert.equal(out.body.payments.production, PAYMENT_PRODUCTION);
});
