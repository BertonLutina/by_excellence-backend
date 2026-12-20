'use strict';

/**
 * Un seul acompte et un seul solde par offre : créer un paiement qui existe déjà
 * renvoie l'existant au lieu d'en ajouter un second (administrateur et client).
 *
 * Convention : contrôleur appelé directement, modèles remplacés le temps d'un test,
 * `db.executeSQL` intercepté avant le require des contrôleurs.
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const db = require('../db/db');
db.executeSQL = async (sql) => {
  const query = String(sql).replace(/\s+/g, ' ');
  if (query.includes('FROM service_requests')) return [{ client_id: 7, client_email: 'client@example.test' }];
  return [];
};

const Payment = require('../models/Payment');
const Offer = require('../models/Offer');
const ServiceRequest = require('../models/ServiceRequest');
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
  paymentFindAll: Payment.findAll,
  paymentCreate: Payment.create,
  offerFindById: Offer.findById,
  requestFindById: ServiceRequest.findById,
};

let created;

test.beforeEach(() => {
  created = [];
  ServiceRequest.findById = async () => ({ id: 3, status: 'offer_accepted', client_email: 'client@example.test' });
  Offer.findById = async () => ({
    id: 5,
    request_id: 3,
    deposit_amount: 100,
    total_amount: 500,
    payment_flow: 'deposit_flow',
  });
  Payment.create = async (data) => {
    created.push(data);
    return { id: 99, ...data };
  };
});

test.afterEach(() => {
  Payment.findAll = originals.paymentFindAll;
  Payment.create = originals.paymentCreate;
  Offer.findById = originals.offerFindById;
  ServiceRequest.findById = originals.requestFindById;
});

const client = { id: 7, role: 'client' };
const admin = { id: 1, role: 'admin' };
const depositBody = { request_id: 3, offer_id: 5, type: 'deposit' };

test('client: a pending deposit already exists, it is returned and nothing is created', async () => {
  Payment.findAll = async () => [{ id: 10, request_id: 3, offer_id: 5, type: 'deposit', status: 'pending', amount: 100 }];

  const res = createMockRes();
  await payments.create({ body: { ...depositBody }, user: client }, res);

  assert.equal(res.statusCode, 200);
  assert.equal(res.body.id, 10);
  assert.equal(created.length, 0);
});

test('client: a paid deposit wins over a duplicate pending one', async () => {
  Payment.findAll = async () => [
    { id: 11, request_id: 3, offer_id: 5, type: 'deposit', status: 'pending', amount: 100 },
    { id: 10, request_id: 3, offer_id: 5, type: 'deposit', status: 'paid', amount: 100 },
  ];

  const res = createMockRes();
  await payments.create({ body: { ...depositBody }, user: client }, res);

  assert.equal(res.statusCode, 200);
  assert.equal(res.body.id, 10);
  assert.equal(created.length, 0);
});

test('client: a refunded or failed deposit does not block a new one', async () => {
  Payment.findAll = async () => [
    { id: 10, request_id: 3, offer_id: 5, type: 'deposit', status: 'refunded', amount: 100 },
    { id: 12, request_id: 3, offer_id: 5, type: 'deposit', status: 'failed', amount: 100 },
  ];

  const res = createMockRes();
  await payments.create({ body: { ...depositBody }, user: client }, res);

  assert.equal(res.statusCode, 201);
  assert.equal(created.length, 1);
  assert.equal(created[0].amount, 100);
  assert.equal(created[0].status, 'pending');
});

test('client: a final payment is also created once', async () => {
  Payment.findAll = async () => [{ id: 20, request_id: 3, offer_id: 5, type: 'final', status: 'pending', amount: 400 }];

  const res = createMockRes();
  await payments.create({ body: { request_id: 3, offer_id: 5, type: 'final' }, user: client }, res);

  assert.equal(res.statusCode, 200);
  assert.equal(res.body.id, 20);
  assert.equal(created.length, 0);
});

test('admin: approving an offer twice does not add a second deposit', async () => {
  Payment.findAll = async () => [{ id: 10, request_id: 3, offer_id: 5, type: 'deposit', status: 'pending', amount: 100 }];

  const res = createMockRes();
  await payments.create({ body: { ...depositBody, amount: 100, status: 'pending' }, user: admin }, res);

  assert.equal(res.statusCode, 200);
  assert.equal(res.body.id, 10);
  assert.equal(created.length, 0);
});

test('admin: a first deposit is created normally', async () => {
  Payment.findAll = async () => [];

  const res = createMockRes();
  await payments.create({ body: { ...depositBody, amount: 100, status: 'pending' }, user: admin }, res);

  assert.equal(res.statusCode, 201);
  assert.equal(created.length, 1);
});

test('admin: installments are not limited to one per offer', async () => {
  Payment.findAll = async () => [{ id: 30, request_id: 3, offer_id: 5, type: 'installment', status: 'pending', installment_index: 1 }];

  const res = createMockRes();
  await payments.create(
    {
      body: { request_id: 3, offer_id: 5, type: 'installment', installment_index: 2, installment_total: 3, amount: 100, due_date: '2027-01-01' },
      user: admin,
    },
    res
  );

  assert.equal(res.statusCode, 201);
  assert.equal(created.length, 1);
});
