const test = require('node:test');
const assert = require('node:assert/strict');

// Avant de charger le contrôleur : il capture ses dépendances.
const db = require('../db/db');
db.executeSQL = async () => [];
let paid = null;
require('../services/paymentPostProcessService').markPaymentPaid = async (id) => { paid = id; return { ok: true }; };
require('../services/paymentConfirmationEmail').sendPaymentConfirmationEmail = async () => {};
require('../services/paymentCommissionService').computeBreakdownForPayment = async () => ({});

const Payment = require('../models/Payment');
const ServiceRequest = require('../models/ServiceRequest');
const Offer = require('../models/Offer');
const functions = require('../controllers/functionsController');

const day = (offset) => new Date(Date.now() + offset * 86400000).toISOString().slice(0, 10);

async function payFinal(eventDate) {
  paid = null;
  const final = { id: 9, request_id: 5, type: 'final', status: 'pending', amount: 7140 };
  Payment.findById = async () => final;
  Payment.findAll = async () => [{ id: 8, type: 'deposit', status: 'paid' }, final];
  ServiceRequest.findById = async () => ({ id: 5, status: 'deposit_paid', preferred_date: eventDate });
  Offer.findById = async () => null;
  const res = {
    statusCode: 200, body: null,
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.body = payload; return this; },
  };
  await functions.invoke(
    { body: { name: 'createStripePayment', params: { payment_id: 9 } }, user: { id: 1, role: 'admin' }, headers: {}, get: () => undefined, protocol: 'http' },
    res,
  );
  return res;
}

test('le solde reste payable après la date limite, et même après la prestation', async () => {
  for (const eventDate of [day(3), day(-20)]) {
    const res = await payFinal(eventDate);
    assert.equal(res.body?.code, undefined, JSON.stringify(res.body));
    assert.equal(paid, 9);
  }
});

test('le solde n’ouvre toujours pas plus de 30 jours avant', async () => {
  const res = await payFinal(day(60));
  assert.equal(res.body.code, 'PAYMENT_WINDOW_NOT_YET');
  assert.equal(paid, null);
});
