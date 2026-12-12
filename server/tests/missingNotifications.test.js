const test = require('node:test');
const assert = require('node:assert/strict');

// Avant tout require : les modules capturent executeSQL au chargement.
// Admin = utilisateur 1, prestataire 8 = utilisateur 5, client = utilisateur 7.
const inserted = [];
const db = require('../db/db');
db.executeSQL = async (sql, params = []) => {
  const query = String(sql).replace(/\s+/g, ' ');
  if (query.includes('INSERT INTO notifications')) {
    inserted.push({ userId: params[0], type: params[1], title: params[2], body: params[3] });
    return { insertId: inserted.length };
  }
  if (query.includes('FROM admins')) return [{ user_id: 1 }];
  if (query.includes('user_id FROM providers')) return [{ user_id: 5 }];
  if (query.includes('WHERE user_id = ?') && query.includes('FROM providers')) return Number(params[0]) === 5 ? [{ id: 8 }] : [];
  if (query.includes('user_id FROM clients')) return [];
  if (query.includes('provider_tier')) return [{ id: 8, provider_tier: 'standard' }];
  if (query.includes('FROM service_requests')) return [{ provider_id: 8, client_id: 7, partnership_id: null }];
  return [];
};

const User = require('../models/User');
const ServiceRequest = require('../models/ServiceRequest');
const Payment = require('../models/Payment');
User.findById = async () => ({ id: 0, role: 'client' });
ServiceRequest.findById = async () => ({ id: 13, client_id: 7, provider_id: 8, status: 'offer_sent' });
Payment.findById = async () => ({ id: 9, request_id: 13, status: 'paid' });

// Les contrôleurs reçoivent des espions ; les vraies fonctions restent testables.
const service = require('../services/notificationService');
const real = { ...service };
const calls = [];
for (const name of [
  'notifyOfferStatusChange',
  'notifyInstallmentRequested',
  'notifyInstallmentDecision',
  'notifyProfileReviewed',
  'notifyPayoutSent',
  'notifyReviewPublished',
]) {
  service[name] = async (...args) => {
    calls.push([name, ...args]);
  };
}

const Offer = require('../models/Offer');
const Provider = require('../models/Provider');
const ProviderPayout = require('../models/ProviderPayout');
const Review = require('../models/Review');
const offers = require('../controllers/offerController');
const providers = require('../controllers/providerController');
const payouts = require('../controllers/providerPayoutController');
const reviews = require('../controllers/reviewController');

test.beforeEach(() => {
  calls.length = 0;
  inserted.length = 0;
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

const ADMIN = { id: 1, role: 'admin' };
const offer = (extra) => ({ id: 45, request_id: 13, provider_id: 8, status: 'sent_to_client', ...extra });
const named = (name) => calls.filter((c) => c[0] === name);

test('a submitted offer is announced to the admin, a draft is not', async () => {
  Offer.create = async (body) => ({ id: 46, ...body });
  for (const status of ['sent_to_admin', 'draft']) {
    await offers.create(
      { body: { request_id: 13, provider_id: 8, items: [{ price: 1 }], status }, user: ADMIN },
      response()
    );
  }
  assert.deepEqual(named('notifyOfferStatusChange'), [['notifyOfferStatusChange', 46, 'sent_to_admin']]);
});

async function updateOffer(before, body, user) {
  Offer.findById = async () => offer(before);
  Offer.update = async () => offer({ ...before, ...body });
  await offers.update({ params: { id: 45 }, body, user }, response());
}

test('asking to pay in instalments is announced', async () => {
  await updateOffer({}, { installment_requested: true, installment_count: 3, installment_status: 'pending' }, { id: 7, role: 'client' });
  assert.equal(named('notifyInstallmentRequested').length, 1);
  assert.equal(named('notifyInstallmentDecision').length, 0);
});

test('the admin answer on instalments is announced to the client', async () => {
  await updateOffer({ installment_status: 'pending', installment_provider_status: 'approved' }, { installment_status: 'approved' }, ADMIN);
  assert.equal(named('notifyInstallmentDecision').length, 1);
});

test('verifying or activating a profile is announced once', async () => {
  const complete = { id: 8, user_id: 5, is_verified: 0, status: 'pending', vat_number: 'BE0123456789', company_number: '0123456789' };
  Provider.findById = async () => complete;
  Provider.update = async (id, data) => ({ ...complete, ...data });
  await providers.updateVerified({ params: { id: 8 }, body: { is_verified: true }, user: ADMIN }, response());
  Provider.findById = async () => ({ ...complete, is_verified: 1 });
  await providers.updateVerified({ params: { id: 8 }, body: { is_verified: true }, user: ADMIN }, response());
  assert.deepEqual(named('notifyProfileReviewed'), [['notifyProfileReviewed', 8, 'verified']]);
});

test('a transfer marked as sent is announced', async () => {
  const order = { id: 41, payment_id: 9, provider_id: 8, amount: 85, currency: 'EUR', status: 'to_pay' };
  ProviderPayout.findById = async () => order;
  ProviderPayout.update = async (id, data) => ({ ...order, ...data });
  await payouts.markPaid({ params: { id: 41 }, user: ADMIN, body: { bank_reference: 'VIR-1' } }, response());
  assert.equal(named('notifyPayoutSent').length, 1);
});

test('a new review is announced to the reviewed provider', async () => {
  Review.create = async (body) => ({ id: 2, ...body });
  await reviews.create({ body: { provider_id: 8, request_id: 13, rating: 5 }, user: ADMIN }, response());
  assert.equal(named('notifyReviewPublished').length, 1);
});

const recipients = () => inserted.map((n) => `${n.userId}:${n.type}`).sort();

test('instalment request reaches the admin and the provider', async () => {
  await real.notifyInstallmentRequested(offer({ installment_count: 3 }));
  assert.deepEqual(recipients(), ['1:offer_status', '5:offer_status']);
  assert.match(inserted[0].body, /3 fois/);
});

test('instalment answer reaches the client and says yes or no', async () => {
  await real.notifyInstallmentDecision(offer({ installment_status: 'rejected' }));
  assert.deepEqual(recipients(), ['7:offer_status']);
  assert.match(inserted[0].title, /refusé/);
});

test('profile, transfer and review notices reach the provider', async () => {
  await real.notifyProfileReviewed(8, 'activated');
  await real.notifyPayoutSent({ provider_id: 8, payment_id: 9, amount: 85 });
  await real.notifyReviewPublished({ provider_id: 8, request_id: 13, rating: 4 });
  assert.deepEqual(recipients(), ['5:payment_received', '5:profile_update', '5:review_published']);
});
