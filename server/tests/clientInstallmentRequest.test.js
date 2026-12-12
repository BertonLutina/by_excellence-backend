const test = require('node:test');
const assert = require('node:assert/strict');

// Avant de charger le contrôleur : entityAccess capture executeSQL au chargement.
// L'utilisateur 7 est le client de la demande 13 ; il n'est pas prestataire.
const db = require('../db/db');
db.executeSQL = async (sql) => {
  const query = String(sql).replace(/\s+/g, ' ');
  if (query.includes('FROM service_requests')) return [{ client_id: 7 }];
  return [];
};

const service = require('../services/notificationService');
service.notifyInstallmentRequested = async () => {};
service.notifyOfferStatusChange = async () => {};
const Offer = require('../models/Offer');
const ServiceRequest = require('../models/ServiceRequest');
ServiceRequest.findById = async () => ({ id: 13, status: 'offer_sent' });
const offers = require('../controllers/offerController');

const CLIENT = { id: 7, role: 'client' };
const REQUEST = { installment_requested: true, installment_count: 3, installment_status: 'pending' };

async function update(before, body) {
  let written = null;
  const stored = { id: 45, request_id: 13, provider_id: 8, status: 'sent_to_client', ...before };
  Offer.findById = async () => stored;
  Offer.update = async (id, payload) => {
    written = payload;
    return { ...stored, ...payload };
  };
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
  await offers.update({ params: { id: 45 }, body, user: CLIENT }, res);
  return { res, written };
}

async function refused(before, body) {
  const { res, written } = await update(before, body);
  assert.equal(res.statusCode, 403, JSON.stringify(body));
  assert.equal(written, null, JSON.stringify(body));
}

test('a client asks to pay in 2 to 5 instalments', async () => {
  for (const installment_count of [2, 5]) {
    const { res, written } = await update({}, { ...REQUEST, installment_count });
    assert.equal(res.statusCode, 200);
    assert.equal(written.installment_status, 'pending');
    assert.equal(written.installment_count, installment_count);
  }
});

test('a client cannot approve or reject their own request', async () => {
  for (const installment_status of ['approved', 'rejected']) {
    await refused({}, { ...REQUEST, installment_status });
    await refused({ installment_requested: 1, installment_status: 'pending' }, { installment_status });
  }
});

test('a client cannot ask for an unreasonable number of instalments', async () => {
  for (const installment_count of [0, 1, 6, 2.5, 'beaucoup']) {
    await refused({}, { ...REQUEST, installment_count });
  }
});

test('a client cannot change a request already made or decided', async () => {
  for (const installment_status of ['pending', 'approved', 'rejected']) {
    await refused({ installment_requested: 1, installment_status }, REQUEST);
  }
});

test('instalments are asked on an offer the client has received and not yet accepted', async () => {
  for (const status of ['draft', 'sent_to_admin', 'accepted', 'rejected']) {
    await refused({ status }, REQUEST);
  }
});

test('accepting the offer still works', async () => {
  const { res, written } = await update({}, { status: 'accepted' });
  assert.equal(res.statusCode, 200);
  assert.deepEqual(written, { status: 'accepted' });
});
