const test = require('node:test');
const assert = require('node:assert/strict');

// Avant de charger le contrôleur : il capture executeSQL au chargement.
const db = require('../db/db');
db.executeSQL = async (sql) => {
  const query = String(sql).replace(/\s+/g, ' ');
  if (query.includes('provider_tier')) return [{ id: 8, provider_tier: 'standard' }];
  return [];
};

const Offer = require('../models/Offer');
const offers = require('../controllers/offerController');

const originals = { findById: Offer.findById, update: Offer.update };
test.afterEach(() => Object.assign(Offer, originals));

const ADMIN = { id: 1, role: 'admin' };

function offer(overrides = {}) {
  return {
    id: 1,
    request_id: 1,
    provider_id: 8,
    items: JSON.stringify([{ price: 1500 }, { price: 3000 }, { price: 4000 }]),
    total_amount: '10200.00',
    deposit_amount: '3060.00',
    deposit_percentage: '30.00',
    commission_mode: 'included',
    payment_flow: 'deposit_flow',
    status: 'sent_to_admin',
    ...overrides,
  };
}

/** PUT /offers/1 par l'admin. Rend la réponse et ce qui a été écrit (null si rien). */
async function approve(stored, body = { status: 'sent_to_client' }) {
  let written = null;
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
  await offers.update({ params: { id: 1 }, body, user: ADMIN }, res);
  return { res, written };
}

test('une offre dont le total ne correspond pas aux lignes ne part pas chez le client', async () => {
  const { res, written } = await approve(offer());

  assert.equal(res.statusCode, 409);
  assert.equal(res.body.code, 'OFFER_TOTAL_MISMATCH');
  assert.equal(written, null);
});

test('une offre dont le total correspond aux lignes est envoyée au client', async () => {
  const { res, written } = await approve(offer({ total_amount: '8500.00' }));

  assert.equal(res.statusCode, 200);
  assert.equal(written.status, 'sent_to_client');
});

test('la commission ajoutée au-dessus des lignes reste acceptée', async () => {
  // 8 500 € + 15 % (prestataire standard)
  const { res } = await approve(offer({ commission_mode: 'on_top', total_amount: '9775.00' }));

  assert.equal(res.statusCode, 200);
});

test('une ancienne offre sans lignes n\'est pas bloquée', async () => {
  const { res } = await approve(offer({ items: null }));

  assert.equal(res.statusCode, 200);
});

test('refuser une offre incohérente reste possible', async () => {
  const { res } = await approve(offer(), { status: 'rejected' });

  assert.equal(res.statusCode, 200);
});
