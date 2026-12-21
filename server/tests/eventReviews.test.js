'use strict';

/**
 * Avis d'invités par QR (/api/event-reviews) : lien réservé au prestataire de la mission,
 * un avis par compte, note 1–5, jamais de nom complet en public, SQL paramétré.
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const db = require('../db/db');
let calls = [];
let handler = () => [];
db.executeSQL = async (sql, params = []) => {
  const norm = String(sql).replace(/\s+/g, ' ').trim();
  calls.push({ sql: norm, params });
  return handler(norm, params);
};

const ctrl = require('../controllers/eventReviewController');

const mkRes = () => ({ statusCode: 200, body: null, status(c) { this.statusCode = c; return this; }, json(p) { this.body = p; return this; } });
const PROVIDER = { id: 7, role: 'provider' };
const OTHER_PROVIDER = { id: 8, role: 'provider' };
const CLIENT = { id: 20, role: 'client' };
const TOKEN = 'a'.repeat(32);

function setup(extra = () => undefined) {
  calls = [];
  handler = (sql, params) => {
    const c = extra(sql, params);
    if (c !== undefined) return c;
    if (sql.startsWith('SELECT id FROM providers WHERE user_id')) return ({ 7: [{ id: 70 }], 8: [{ id: 80 }] })[params[0]] || [];
    if (sql.startsWith('SELECT id, provider_id, status FROM service_requests')) return [{ id: 5, provider_id: 70, status: 'date_confirmed' }];
    if (sql.includes('FROM review_links l')) return [{ request_id: 5, provider_id: 70, status: 'date_confirmed', provider_name: 'Mufi' }];
    return [];
  };
}

test('shortName ne révèle jamais le nom complet', () => {
  assert.equal(ctrl.shortName('Marie Dupont'), 'Marie D.');
  assert.equal(ctrl.shortName('Josh'), 'Josh');
  assert.equal(ctrl.shortName(''), 'Invité');
});

test('createLink : refus pour un autre prestataire et pour un client', async () => {
  setup();
  let res = mkRes();
  await ctrl.createLink({ user: OTHER_PROVIDER, body: { request_id: 5 } }, res);
  assert.equal(res.statusCode, 403);
  res = mkRes();
  await ctrl.createLink({ user: CLIENT, body: { request_id: 5 } }, res);
  assert.equal(res.statusCode, 403);
});

test('createLink : le prestataire de la mission obtient un jeton de 32 hex', async () => {
  setup();
  const res = mkRes();
  await ctrl.createLink({ user: PROVIDER, body: { request_id: 5 } }, res);
  assert.equal(res.statusCode, 201);
  assert.match(res.body.token, /^[a-f0-9]{32}$/);
  assert.ok(calls.some((c) => c.sql.startsWith('INSERT INTO review_links') && c.params.includes(5)));
});

test('createLink : refus tant que la mission n’est pas engagée', async () => {
  setup((sql) => (sql.startsWith('SELECT id, provider_id, status FROM service_requests') ? [{ id: 5, provider_id: 70, status: 'offer_sent' }] : undefined));
  const res = mkRes();
  await ctrl.createLink({ user: PROVIDER, body: { request_id: 5 } }, res);
  assert.equal(res.statusCode, 409);
});

test('submit : jeton invalide, note hors limites, doublon, succès', async () => {
  setup();
  let res = mkRes();
  await ctrl.submit({ user: CLIENT, params: { token: 'x' }, body: { rating: 5 } }, res);
  assert.equal(res.statusCode, 404);

  for (const rating of [0, 6, 3.5, 'abc', null]) {
    res = mkRes();
    await ctrl.submit({ user: CLIENT, params: { token: TOKEN }, body: { rating } }, res);
    assert.equal(res.statusCode, 400, `rating ${rating}`);
  }

  setup((sql) => {
    if (sql.startsWith('INSERT INTO event_reviews')) { const e = new Error('dup'); e.code = 'ER_DUP_ENTRY'; throw e; }
    if (sql.startsWith('SELECT full_name')) return [{ full_name: 'Marie Dupont', is_email_verified: 1 }];
  });
  res = mkRes();
  await ctrl.submit({ user: CLIENT, params: { token: TOKEN }, body: { rating: 4 } }, res);
  assert.equal(res.statusCode, 409);

  setup((sql) => (sql.startsWith('SELECT full_name') ? [{ full_name: 'Marie Dupont', is_email_verified: 1 }] : undefined));
  res = mkRes();
  await ctrl.submit({ user: CLIENT, params: { token: TOKEN }, body: { rating: 5, comment: '  Superbe\u0000 soirée  ' } }, res);
  assert.equal(res.statusCode, 201);
  const ins = calls.find((c) => c.sql.startsWith('INSERT INTO event_reviews'));
  assert.deepEqual(ins.params, [5, 70, 20, 'Marie D.', 5, 'Superbe soirée']);
});

test('submit : le prestataire de la mission ne peut pas se noter', async () => {
  setup();
  const res = mkRes();
  await ctrl.submit({ user: PROVIDER, params: { token: TOKEN }, body: { rating: 5 } }, res);
  assert.equal(res.statusCode, 403);
});

test('listForProvider : noms courts, note agrégée, id invalide refusé', async () => {
  setup((sql) => {
    if (sql.includes('FROM event_reviews WHERE provider_id')) return [{ id: 1, author_name: 'Marie D.', rating: 5, comment: 'Top', created_at: '2027-01-02' }];
    if (sql.includes('FROM reviews WHERE provider_id')) return [{ id: 9, rating: 3, comment: '', provider_response: null, created_at: '2027-01-01' }];
  });
  let res = mkRes();
  await ctrl.listForProvider({ params: { providerId: '70' } }, res);
  assert.equal(res.body.count, 2);
  assert.equal(res.body.rating, 4);
  assert.equal(res.body.items[0].author, 'Marie D.');
  assert.ok(!JSON.stringify(res.body).includes('user_id'));
  res = mkRes();
  await ctrl.listForProvider({ params: { providerId: '1 OR 1=1' } }, res);
  assert.equal(res.statusCode, 400);
});

const days = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
const linkRow = (date) => ({ request_id: 5, provider_id: 70, status: 'date_confirmed', provider_name: 'Mufi', event_date: date });
const okUser = (sql) => (sql.startsWith('SELECT full_name') ? [{ full_name: 'Marie Dupont', is_email_verified: 1 }] : undefined);

test('submit : refusé avant le jour de l\'événement et après 14 jours', async () => {
  for (const [date, reason] of [[days(5), 'too_early'], [days(-20), 'expired']]) {
    setup((sql) => (sql.includes('FROM review_links l') ? [linkRow(date)] : okUser(sql)));
    const res = mkRes();
    await ctrl.submit({ user: CLIENT, params: { token: TOKEN }, body: { rating: 5 } }, res);
    assert.equal(res.statusCode, 409);
    assert.equal(res.body.reason, reason);
    assert.ok(!calls.some((c) => c.sql.startsWith('INSERT INTO event_reviews')));
  }
  setup((sql) => (sql.includes('FROM review_links l') ? [linkRow(days(-3))] : okUser(sql)));
  const res = mkRes();
  await ctrl.submit({ user: CLIENT, params: { token: TOKEN }, body: { rating: 5 } }, res);
  assert.equal(res.statusCode, 201);
});

test('submit : email non vérifié refusé, client réservataire renvoyé vers son avis, plafond par mission', async () => {
  setup((sql) => (sql.startsWith('SELECT full_name') ? [{ full_name: 'Jetable', is_email_verified: 0 }] : undefined));
  let res = mkRes();
  await ctrl.submit({ user: CLIENT, params: { token: TOKEN }, body: { rating: 5 } }, res);
  assert.equal(res.statusCode, 403);
  assert.equal(res.body.reason, 'email_not_verified');

  setup((sql) => (sql.includes('AS ok FROM service_requests') ? [{ ok: 1 }] : okUser(sql)));
  res = mkRes();
  await ctrl.submit({ user: CLIENT, params: { token: TOKEN }, body: { rating: 5 } }, res);
  assert.equal(res.statusCode, 403);
  assert.equal(res.body.reason, 'use_booking_review');

  setup((sql) => (sql.includes('COUNT(*) AS n FROM event_reviews') ? [{ n: 40 }] : okUser(sql)));
  res = mkRes();
  await ctrl.submit({ user: CLIENT, params: { token: TOKEN }, body: { rating: 5 } }, res);
  assert.equal(res.statusCode, 409);
  assert.equal(res.body.reason, 'too_many');
});

test('getLink : indique la fenêtre d\'avis', async () => {
  setup((sql) => (sql.includes('FROM review_links l') ? [linkRow(days(5))] : undefined));
  const res = mkRes();
  await ctrl.getLink({ user: CLIENT, params: { token: TOKEN } }, res);
  assert.equal(res.body.window, 'too_early');
  assert.ok(res.body.opens_on);
});
