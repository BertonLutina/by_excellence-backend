const test = require('node:test');
const assert = require('node:assert/strict');

process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret-for-open-points-0123456789';

// Avant de charger les contrôleurs : ils capturent executeSQL au chargement.
// L'utilisateur 7 est le client de la demande 13.
let clientStatus = 'active';
const db = require('../db/db');
db.executeSQL = async (sql) => {
  const query = String(sql).replace(/\s+/g, ' ');
  if (query.includes('SELECT status FROM clients')) return [{ status: clientStatus }];
  if (query.includes('FROM service_requests')) return [{ client_id: 7, client_email: 'c@example.test' }];
  return [];
};

const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { JWT_SECRET } = require('../../constants/constant');
const notifications = require('../services/notificationService');
const sent = [];
for (const name of [
  'notifyOfferStatusChange', 'notifyRequestStatusChange', 'notifyDisputeOpened',
  'notifyDisputeResolved', 'notifyDeliveryConfirmed', 'notifyInstallmentPaid',
]) {
  notifications[name] = async () => { sent.push(name); };
}

const User = require('../models/User');
const Client = require('../models/Client');
const Provider = require('../models/Provider');
const Admin = require('../models/Admin');
const Offer = require('../models/Offer');
const Payment = require('../models/Payment');
const Dispute = require('../models/Dispute');
const ServiceRequest = require('../models/ServiceRequest');
const auth = require('../controllers/authController');
const offers = require('../controllers/offerController');
const escrow = require('../controllers/escrowController');
const { authenticate } = require('../middleware/auth');
const { assessReviewEligibility } = require('../utils/reviewEligibility');
const { installmentDueDate } = require('../utils/paymentWindow');
const { holdPatch } = require('../utils/escrowHold');

// Jours comptés en Belgique, comme la règle : après minuit, UTC est encore la veille.
const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Brussels' }).format(new Date());
const day = (offset) => new Date(Date.parse(today) + offset * 86400000).toISOString().slice(0, 10);

function response() {
  return {
    statusCode: 200,
    body: null,
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.body = payload; return this; },
  };
}

async function login(status, role = 'client') {
  User.findByEmail = async () => ({ id: 7, email: 'c@example.test', password_hash: await bcrypt.hash('pw-for-test', 4), role });
  ServiceRequest.attachClientIdByEmail = async () => {};
  Client.findByUserId = async () => ({ id: 3, user_id: 7, status });
  Provider.findByUserId = async () => null;
  Admin.findByUserId = async () => null;
  const res = response();
  await auth.login({ body: { email: 'c@example.test', password: 'pw-for-test' } }, res);
  return res;
}

test('un client désactivé ne peut plus se connecter ; « en attente » le peut', async () => {
  const blocked = await login('inactive');
  assert.equal(blocked.statusCode, 403);
  assert.equal(blocked.body.code, 'ACCOUNT_DISABLED');
  assert.equal(blocked.body.token, undefined);
  assert.equal((await login('pending')).statusCode, 200);
});

test('la session déjà ouverte d’un client désactivé est coupée', async () => {
  const req = { headers: { authorization: `Bearer ${jwt.sign({ id: 7, role: 'client' }, JWT_SECRET)}` } };
  let passed = 0;
  clientStatus = 'inactive';
  const res = response();
  await authenticate(req, res, () => { passed += 1; });
  assert.equal(res.statusCode, 401);
  assert.equal(res.body.code, 'ACCOUNT_DISABLED');
  assert.equal(passed, 0);
  clientStatus = 'active';
  await authenticate(req, response(), () => { passed += 1; });
  assert.equal(passed, 1);
});

test('refuser une offre renvoie la demande à l’étude', async () => {
  const written = [];
  const offer = { id: 45, request_id: 13, provider_id: 8, status: 'sent_to_client' };
  Offer.findById = async () => offer;
  Offer.update = async (id, data) => ({ ...offer, ...data });
  Offer.findAll = async () => [];
  ServiceRequest.findById = async () => ({ id: 13, client_id: 7, status: 'offer_sent' });
  ServiceRequest.update = async (id, data) => { written.push(data); return data; };
  const res = response();
  await offers.update({ params: { id: 45 }, body: { status: 'rejected' }, user: { id: 7, role: 'client' } }, res);
  assert.equal(res.statusCode, 200);
  assert.deepEqual(written, [{ status: 'in_review' }]);
});

test('un paiement reçu est gardé jusqu’à la prestation', () => {
  const patch = holdPatch({ preferred_date: day(20) });
  assert.equal(patch.escrow_status, 'held');
  assert.equal(patch.auto_release_at.slice(0, 10), day(23));
  assert.equal(holdPatch({ preferred_date: day(-10) }).auto_release_at.slice(0, 10), day(3));
  assert.equal(holdPatch({}).auto_release_at, null);
});

function escrowSetup(eventDate, state = 'held') {
  const payment = { id: 8, request_id: 13, escrow_status: state, provider_net_amount: 100 };
  Payment.findById = async () => payment;
  Payment.update = async (id, data) => Object.assign(payment, data);
  ServiceRequest.findById = async () => ({ id: 13, client_id: 7, preferred_date: eventDate, status: 'completed' });
  Dispute.create = async (data) => ({ id: 1, ...data });
  return payment;
}
const asClient = (body = {}) => ({ params: { id: 8 }, body, user: { id: 7, role: 'client' } });

test('le client ne libère pas l’argent avant le jour de la prestation', async () => {
  const payment = escrowSetup(day(5));
  const early = response();
  await escrow.confirmDelivery(asClient(), early);
  assert.equal(early.statusCode, 403);
  assert.equal(early.body.code, 'SERVICE_NOT_YET_DELIVERED');
  assert.equal(payment.escrow_status, 'held');

  const done = escrowSetup(day(-1));
  sent.length = 0;
  await escrow.confirmDelivery(asClient(), response());
  assert.equal(done.escrow_status, 'released');
  assert.ok(sent.includes('notifyDeliveryConfirmed'));
});

test('ouvrir un litige gèle l’argent et prévient l’admin', async () => {
  const payment = escrowSetup(day(5));
  sent.length = 0;
  const res = response();
  await escrow.openDispute(asClient({ reason: 'Personne n’est venu' }), res);
  assert.equal(res.statusCode, 201);
  assert.equal(payment.escrow_status, 'disputed');
  assert.ok(sent.includes('notifyDisputeOpened'));
});

test('pas d’avis avant le jour de la prestation', () => {
  const base = { payments: [{ status: 'paid' }], clientId: 7, rating: 5 };
  const request = { client_id: 7, status: 'completed' };
  assert.equal(assessReviewEligibility({ ...base, request: { ...request, preferred_date: day(5) } }).reason, 'service_not_done');
  assert.equal(assessReviewEligibility({ ...base, request: { ...request, preferred_date: day(-1) } }).ok, true);
});

test('chaque tranche a une échéance, la dernière 7 jours avant l’événement', () => {
  const now = new Date('2027-01-01T10:00:00');
  const due = (i) => installmentDueDate('2027-03-08', i, 3, now).slice(0, 10);
  assert.deepEqual([due(1), due(2), due(3)], ['2027-01-21', '2027-02-09', '2027-03-01']);
  assert.equal(installmentDueDate(null, 1, 3, now), null);
  assert.equal(installmentDueDate('2027-01-03', 1, 3, now).slice(0, 10), '2027-01-01');
});
