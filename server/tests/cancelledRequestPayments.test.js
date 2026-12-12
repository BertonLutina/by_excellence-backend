const test = require('node:test');
const assert = require('node:assert/strict');

// Avant de charger les contrôleurs : entityAccess capture executeSQL au chargement.
const db = require('../db/db');
db.executeSQL = async (sql) => {
  const query = String(sql).replace(/\s+/g, ' ');
  if (query.includes('FROM service_requests')) return [{ client_id: 7, client_email: 'client@example.test' }];
  return [];
};

const Payment = require('../models/Payment');
const Offer = require('../models/Offer');
const ServiceRequest = require('../models/ServiceRequest');
const functions = require('../controllers/functionsController');
const payments = require('../controllers/paymentController');

function createMockRes() {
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

const originals = {
  paymentFindById: Payment.findById,
  paymentFindAll: Payment.findAll,
  paymentCreate: Payment.create,
  paymentUpdate: Payment.update,
  offerFindById: Offer.findById,
  requestFindById: ServiceRequest.findById,
};

function cancelledRequest() {
  ServiceRequest.findById = async () => ({ id: 3, status: 'cancelled', client_email: 'client@example.test' });
}

test.afterEach(() => {
  Payment.findById = originals.paymentFindById;
  Payment.findAll = originals.paymentFindAll;
  Payment.create = originals.paymentCreate;
  Payment.update = originals.paymentUpdate;
  Offer.findById = originals.offerFindById;
  ServiceRequest.findById = originals.requestFindById;
});

test('checkout is refused on a cancelled request', async () => {
  cancelledRequest();
  Payment.findById = async () => ({ id: 11, request_id: 3, type: 'deposit', status: 'pending', amount: 100 });

  const res = createMockRes();
  await functions.invoke(
    { body: { name: 'createStripePayment', params: { payment_id: 11 } }, user: { id: 7, role: 'client' }, headers: {} },
    res
  );

  assert.equal(res.statusCode, 400);
  assert.equal(res.body.code, 'REQUEST_CANCELLED');
});

test('a client cannot create a payment on a cancelled request', async () => {
  cancelledRequest();
  Offer.findById = async () => ({ id: 5, request_id: 3, deposit_amount: 100, total_amount: 500 });
  let created = false;
  Payment.create = async () => {
    created = true;
    return { id: 99 };
  };

  const res = createMockRes();
  await payments.create({ body: { request_id: 3, offer_id: 5, type: 'deposit' }, user: { id: 7, role: 'client' } }, res);

  assert.equal(res.statusCode, 400);
  assert.equal(res.body.code, 'REQUEST_CANCELLED');
  assert.equal(created, false);
});

test('an admin cannot mark a payment paid on a cancelled request', async () => {
  cancelledRequest();
  Payment.findById = async () => ({ id: 11, request_id: 3, type: 'deposit', status: 'pending', amount: 100 });
  let written = false;
  Payment.update = async () => {
    written = true;
    return null;
  };

  const res = createMockRes();
  await payments.update({ params: { id: 11 }, body: { status: 'paid' }, user: { id: 1, role: 'admin' } }, res);

  assert.equal(res.statusCode, 400);
  assert.equal(res.body.code, 'REQUEST_CANCELLED');
  assert.equal(written, false);
});

test('overdue final payments leave out cancelled requests', async () => {
  Payment.findAll = async () => [{ id: 1, request_id: 3, type: 'final', status: 'pending' }];
  ServiceRequest.findById = async () => ({ id: 3, status: 'cancelled', preferred_date: '2020-01-01' });

  const res = createMockRes();
  await payments.getOverdueFinals({}, res);

  assert.deepEqual(res.body, []);
});
