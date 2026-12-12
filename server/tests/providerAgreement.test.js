const test = require('node:test');
const assert = require('node:assert/strict');

// Avant de charger les contrôleurs : ils capturent executeSQL au chargement.
// L'utilisateur 9 est le prestataire n°8 ; l'utilisateur 7 le client.
const db = require('../db/db');
db.executeSQL = async (sql, params = []) => {
  const query = String(sql).replace(/\s+/g, ' ');
  if (query.includes('FROM providers WHERE user_id')) return Number(params[0]) === 9 ? [{ id: 8 }] : [];
  if (query.includes('FROM service_requests')) return [{ client_id: 7, client_email: 'c@example.test' }];
  return [];
};

const notifications = require('../services/notificationService');
const sent = [];
for (const name of [
  'notifyOfferStatusChange', 'notifyRequestStatusChange', 'notifyInstallmentRequested',
  'notifyInstallmentDecision', 'notifyProviderAgreed', 'notifyInstallmentPaid', 'notifyDeliveryConfirmed',
]) {
  notifications[name] = async () => { sent.push(name); };
}

const Offer = require('../models/Offer');
const Payment = require('../models/Payment');
const ServiceRequest = require('../models/ServiceRequest');
const offers = require('../controllers/offerController');
const { updateServiceRequestStatusAfterPayment } = require('../services/paymentPostProcessService');
const { completeIfServiceDone } = require('../services/requestCompletionService');

const PROVIDER = { id: 9, role: 'provider' };
const ADMIN = { id: 1, role: 'admin' };

function response() {
  return {
    statusCode: 200,
    body: null,
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.body = payload; return this; },
  };
}

async function updateOffer(user, body, over = {}) {
  const offer = {
    id: 45, request_id: 13, provider_id: 8, status: 'sent_to_client',
    installment_requested: 1, installment_count: 3, installment_status: 'pending',
    installment_provider_status: null, ...over,
  };
  let written = null;
  Offer.findById = async () => offer;
  Offer.update = async (id, data) => { written = data; return { ...offer, ...data }; };
  sent.length = 0;
  const res = response();
  await offers.update({ params: { id: 45 }, body, user }, res);
  return { res, written };
}

test('le prestataire donne son accord sur les tranches, et l’admin est prévenu', async () => {
  const { res, written } = await updateOffer(PROVIDER, { installment_provider_status: 'approved' });
  assert.equal(res.statusCode, 200);
  assert.deepEqual(written, { installment_provider_status: 'approved' });
  assert.ok(sent.includes('notifyProviderAgreed'));
});

test('un refus du prestataire clôt la demande de tranches et prévient le client', async () => {
  const { written } = await updateOffer(PROVIDER, { installment_provider_status: 'rejected' });
  assert.deepEqual(written, { installment_provider_status: 'rejected', installment_status: 'rejected' });
  assert.ok(sent.includes('notifyInstallmentDecision'));
});

test('le prestataire ne répond qu’une fois, et seulement à une demande en cours', async () => {
  for (const over of [{ installment_provider_status: 'approved' }, { installment_status: null }, { status: 'accepted' }]) {
    const { res, written } = await updateOffer(PROVIDER, { installment_provider_status: 'rejected' }, over);
    assert.equal(res.statusCode, 403);
    assert.equal(written, null);
  }
});

test('le prestataire ne peut rien glisser d’autre avec sa réponse', async () => {
  const { res, written } = await updateOffer(PROVIDER, { installment_provider_status: 'approved', total_amount: 9999 });
  assert.equal(res.statusCode, 403);
  assert.equal(written, null);
});

test('l’admin ne peut pas accepter les tranches sans l’accord du prestataire', async () => {
  const blocked = await updateOffer(ADMIN, { installment_status: 'approved' });
  assert.equal(blocked.res.statusCode, 409);
  assert.equal(blocked.res.body.code, 'PROVIDER_APPROVAL_PENDING');
  assert.equal(blocked.written, null);
  const agreed = await updateOffer(ADMIN, { installment_status: 'approved' }, { installment_provider_status: 'approved' });
  assert.equal(agreed.res.statusCode, 200);
  const refused = await updateOffer(ADMIN, { installment_status: 'rejected' });
  assert.equal(refused.res.statusCode, 200);
});

function money(payments, status = 'date_confirmed') {
  const written = [];
  ServiceRequest.findById = async () => ({ id: 13, client_id: 7, status });
  ServiceRequest.update = async (id, data) => { written.push(data.status); return data; };
  Payment.findAll = async () => payments;
  return written;
}

test('tout payé mais argent encore gardé : la demande n’est pas « terminée »', async () => {
  const written = money([]);
  sent.length = 0;
  await updateServiceRequestStatusAfterPayment(
    { id: 9, request_id: 13, type: 'final', escrow_status: 'held' },
    { id: 13, status: 'deposit_paid' },
    { fromWebhook: false },
  );
  assert.deepEqual(written, ['date_confirmed']);
  assert.deepEqual(sent, ['notifyInstallmentPaid']);
});

test('la demande passe « terminée » quand tout est payé et libéré', async () => {
  const paid = (escrow) => ({ type: 'final', status: 'paid', escrow_status: escrow });
  for (const blocked of [
    [paid('held')], [paid('disputed')], [paid('released'), { type: 'final', status: 'pending' }],
    [paid('refunded')], [],
  ]) {
    const written = money(blocked);
    await completeIfServiceDone(13);
    assert.deepEqual(written, []);
  }
  const written = money([paid('released'), paid(null)]);
  await completeIfServiceDone(13);
  assert.deepEqual(written, ['completed']);
  const cancelled = money([paid('released')], 'cancelled');
  await completeIfServiceDone(13);
  assert.deepEqual(cancelled, []);
});
