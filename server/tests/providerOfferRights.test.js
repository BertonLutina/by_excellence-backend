const test = require('node:test');
const assert = require('node:assert/strict');

// Avant de charger le contrôleur : entityAccess capture executeSQL au chargement.
// L'utilisateur 5 est le prestataire 8 (palier standard).
const db = require('../db/db');
db.executeSQL = async (sql) => {
  const query = String(sql).replace(/\s+/g, ' ');
  if (query.includes('WHERE user_id = ?')) return [{ id: 8 }];
  if (query.includes('provider_tier')) return [{ id: 8, provider_tier: 'standard' }];
  if (query.includes('FROM service_requests')) return [{ provider_id: 8, client_id: 7, partnership_id: null }];
  return [];
};

const Offer = require('../models/Offer');
const offers = require('../controllers/offerController');

const originals = {
  findById: Offer.findById,
  create: Offer.create,
  update: Offer.update,
  delete: Offer.delete,
};

test.afterEach(() => Object.assign(Offer, originals));

const PROVIDER = { id: 5, role: 'provider' };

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

function storedOffer(status) {
  return {
    id: 45,
    request_id: 13,
    provider_id: 8,
    items: [{ item_type: 'service', price: 500 }],
    total_amount: 500,
    deposit_amount: 150,
    deposit_percentage: 30,
    commission_mode: 'included',
    payment_flow: 'deposit_flow',
    status,
  };
}

/** PUT /offers/45. Rend la réponse et ce qui a été écrit (null si rien). */
async function update(status, body, user = PROVIDER) {
  let written = null;
  Offer.findById = async () => storedOffer(status);
  Offer.update = async (id, payload) => {
    written = payload;
    return { ...storedOffer(status), ...payload };
  };
  const res = response();
  await offers.update({ params: { id: 45 }, body, user }, res);
  return { res, written };
}

async function create(body) {
  let written = null;
  Offer.create = async (payload) => {
    written = payload;
    return { id: 46, ...payload };
  };
  const res = response();
  await offers.create(
    { body: { request_id: 13, provider_id: 8, items: [{ item_type: 'service', price: 500 }], ...body }, user: PROVIDER },
    res
  );
  return { res, written };
}

async function remove(status) {
  let deleted = false;
  Offer.findById = async () => storedOffer(status);
  Offer.delete = async () => {
    deleted = true;
  };
  const res = response();
  await offers.remove({ params: { id: 45 }, user: PROVIDER }, res);
  return { res, deleted };
}

test('a provider cannot send their offer to the client or accept it', async () => {
  for (const status of ['sent_to_client', 'accepted']) {
    const { res, written } = await update('sent_to_admin', { status });
    assert.equal(res.statusCode, 403, status);
    assert.equal(written, null, status);
  }
});

test('a provider cannot change an offer once it has left the admin', async () => {
  for (const status of ['sent_to_client', 'accepted', 'rejected', 'expired']) {
    const { res, written } = await update(status, { items: [{ item_type: 'service', price: 900 }] });
    assert.equal(res.statusCode, 403, status);
    assert.equal(res.body.code, 'OFFER_LOCKED', status);
    assert.equal(written, null, status);
  }
});

test('a provider completes an admin draft and submits it', async () => {
  const { res, written } = await update('draft', {
    status: 'sent_to_admin',
    items: [{ item_type: 'service', price: 700 }],
  });
  assert.equal(res.statusCode, 200);
  assert.equal(written.status, 'sent_to_admin');
  assert.equal(written.total_amount, 700);
});

test('a provider still edits an offer waiting for the admin', async () => {
  const { res, written } = await update('sent_to_admin', { description: 'Nouveau détail' });
  assert.equal(res.statusCode, 200);
  assert.equal(written.description, 'Nouveau détail');
});

test('amounts sent without items are recalculated from the stored lines', async () => {
  const { written } = await update('sent_to_admin', { total_amount: 9999, deposit_amount: 9999 });
  assert.equal(written.total_amount, 500);
  assert.equal(written.deposit_amount, 150);
});

test('a provider cannot decide the installment plan', async () => {
  const { written } = await update('sent_to_admin', {
    description: 'x',
    installment_requested: true,
    installment_count: 5,
    installment_status: 'approved',
  });
  assert.equal(written.installment_status, undefined);
  assert.equal(written.installment_requested, undefined);
  assert.equal(written.installment_count, undefined);
});

test('the admin keeps full control of the status', async () => {
  const { res, written } = await update('sent_to_admin', { status: 'sent_to_client' }, { id: 1, role: 'admin' });
  assert.equal(res.statusCode, 200);
  assert.equal(written.status, 'sent_to_client');
});

test('a provider cannot create an offer already sent or accepted', async () => {
  for (const status of ['sent_to_client', 'accepted', 'sent']) {
    const { res, written } = await create({ status });
    assert.equal(res.statusCode, 403, status);
    assert.equal(written, null, status);
  }
});

test('a provider creates an offer for the admin to review', async () => {
  const { res, written } = await create({ status: 'sent_to_admin', installment_status: 'approved' });
  assert.equal(res.statusCode, 201);
  assert.equal(written.status, 'sent_to_admin');
  assert.equal(written.installment_status, undefined);
});

test('a provider cannot delete an offer the client has received', async () => {
  for (const status of ['sent_to_client', 'accepted']) {
    const { res, deleted } = await remove(status);
    assert.equal(res.statusCode, 403, status);
    assert.equal(deleted, false, status);
  }
});

test('a provider can still delete an offer the client has not seen', async () => {
  const { res, deleted } = await remove('draft');
  assert.equal(res.statusCode, 200);
  assert.equal(deleted, true);
});
