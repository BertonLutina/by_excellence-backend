process.env.JWT_SECRET = 'test-secret-for-offer-links-0123456789abcdef';
const test = require('node:test');
const assert = require('node:assert/strict');

// Avant de charger les contrôleurs : ils capturent executeSQL au chargement.
// L'utilisateur 7 est le client de la demande 13 ; il n'est pas prestataire.
const db = require('../db/db');
db.executeSQL = async (sql) => {
  const query = String(sql).replace(/\s+/g, ' ');
  if (query.includes('FROM service_requests')) return [{ client_id: 7 }];
  return [];
};

const service = require('../services/notificationService');
service.notifyOfferStatusChange = async () => {};
service.notifyRequestStatusChange = async () => {};
const Offer = require('../models/Offer');
const Payment = require('../models/Payment');
const ServiceRequest = require('../models/ServiceRequest');
const offers = require('../controllers/offerController');
const requests = require('../controllers/serviceRequestController');
const respond = require('../controllers/offerRespondController');
const { makeOfferActionToken } = require('../utils/offerActionToken');

const CLIENT = { id: 7, role: 'client' };
let written = [];

function setup({ offerStatus = 'sent_to_client', requestStatus = 'offer_sent' } = {}) {
  written = [];
  const offer = { id: 45, request_id: 13, provider_id: 8, status: offerStatus, total_amount: 500, deposit_amount: 150 };
  const request = { id: 13, client_id: 7, client_email: 'client@example.test', status: requestStatus };
  Offer.findById = async () => offer;
  Offer.update = async (id, data) => {
    written.push(['offer', data]);
    return { ...offer, ...data };
  };
  Offer.findAll = async () => (offerStatus === 'accepted' ? [offer] : []);
  ServiceRequest.findById = async () => request;
  ServiceRequest.update = async (id, data) => {
    written.push(['request', data]);
    return { ...request, ...data };
  };
  Payment.findAll = async () => [];
  Payment.create = async () => ({ id: 1 });
}

function response() {
  return {
    statusCode: 200,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    type() {
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    },
    send(payload) {
      this.body = payload;
      return this;
    },
  };
}

async function answerOffer(status) {
  const res = response();
  await offers.update({ params: { id: 45 }, body: { status }, user: CLIENT }, res);
  return res;
}

async function acceptRequest() {
  const res = response();
  await requests.update({ params: { id: 13 }, body: { status: 'offer_accepted' }, user: CLIENT }, res);
  return res;
}

async function emailLink(action) {
  const res = response();
  const token = makeOfferActionToken('45', 'client@example.test');
  await respond.get({ query: { offer_id: '45', action, token } }, res);
  return res;
}

test('a client answers only an offer that was sent to them', async () => {
  for (const offerStatus of ['draft', 'sent_to_admin', 'rejected', 'expired']) {
    setup({ offerStatus });
    assert.equal((await answerOffer('accepted')).statusCode, 403, offerStatus);
    assert.deepEqual(written, [], offerStatus);
  }
  setup({ offerStatus: 'accepted' });
  assert.equal((await answerOffer('rejected')).statusCode, 403);
});

test('a client accepts or rejects a received offer', async () => {
  for (const status of ['accepted', 'rejected']) {
    setup();
    assert.equal((await answerOffer(status)).statusCode, 200, status);
  }
});

test('an offer cannot be accepted on a cancelled request', async () => {
  setup({ requestStatus: 'cancelled' });
  assert.equal((await answerOffer('accepted')).statusCode, 403);
  assert.deepEqual(written, []);
});

test('a request cannot be marked accepted without an accepted offer', async () => {
  for (const state of [{ requestStatus: 'offer_sent' }, { offerStatus: 'accepted', requestStatus: 'cancelled' }]) {
    setup(state);
    assert.equal((await acceptRequest()).statusCode, 403, state.requestStatus);
    assert.deepEqual(written, []);
  }
});

test('the request follows an accepted offer', async () => {
  setup({ offerStatus: 'accepted', requestStatus: 'offer_accepted' });
  assert.equal((await acceptRequest()).statusCode, 200);
});

test('the e-mail link does not accept or reject an offer that is not awaiting an answer', async () => {
  for (const [offerStatus, action] of [['sent_to_admin', 'accept'], ['expired', 'accept'], ['accepted', 'reject']]) {
    setup({ offerStatus });
    assert.equal((await emailLink(action)).statusCode, 409, `${offerStatus} ${action}`);
    assert.deepEqual(written, []);
  }
  setup({ requestStatus: 'cancelled' });
  assert.equal((await emailLink('accept')).statusCode, 409);
});

test('the e-mail link still accepts a received offer', async () => {
  setup();
  assert.equal((await emailLink('accept')).statusCode, 200);
  assert.deepEqual(written[0], ['offer', { status: 'accepted' }]);
});

test('the e-mail link rejects the guessable legacy token', async () => {
  // Ancien jeton : base64(offerId + email) tronqué à 16 caractères, calculable sans secret.
  const forged = Buffer.from('45client@example.test', 'utf8').toString('base64').substring(0, 16);
  setup();
  const res = response();
  await respond.get({ query: { offer_id: '45', action: 'accept', token: forged } }, res);
  assert.equal(res.statusCode, 403);
  assert.deepEqual(written, []);
});

test('the e-mail link token is bound to the offer and to the client e-mail', () => {
  const token = makeOfferActionToken('45', 'client@example.test');
  assert.notEqual(token, makeOfferActionToken('46', 'client@example.test'));
  assert.notEqual(token, makeOfferActionToken('45', 'other@example.test'));
  assert.ok(token.length >= 43, 'HMAC-SHA256 in base64url');
});

test('the e-mail link token cannot be built without a server secret', () => {
  const saved = process.env.JWT_SECRET;
  delete require.cache[require.resolve('../utils/offerActionToken')];
  delete require.cache[require.resolve('../../constants/constant')];
  process.env.JWT_SECRET = '';
  const fresh = require('../utils/offerActionToken');
  assert.throws(() => fresh.makeOfferActionToken('45', 'client@example.test'));
  process.env.JWT_SECRET = saved;
  delete require.cache[require.resolve('../utils/offerActionToken')];
  delete require.cache[require.resolve('../../constants/constant')];
});
