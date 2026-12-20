'use strict';

/**
 * Non-régression IDOR — GET /reviews.
 * Un compte connecté ne doit plus lister les avis de toute la plateforme
 * avec le client_id et le request_id d’autrui.
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const db = require('../db/db');
let sqlHandler = () => [];
db.executeSQL = async (sql, params = []) => {
  const norm = String(sql).replace(/\s+/g, ' ').trim();
  return sqlHandler(norm, params);
};

const reviewController = require('../controllers/reviewController');
const Review = require('../models/Review');
const ServiceRequest = require('../models/ServiceRequest');

function createMockRes() {
  return {
    statusCode: 200,
    body: null,
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.body = payload; return this; },
  };
}

function stub(target, overrides) {
  const saved = {};
  for (const k of Object.keys(overrides)) { saved[k] = target[k]; target[k] = overrides[k]; }
  return () => { for (const k of Object.keys(saved)) target[k] = saved[k]; };
}

function withStubs(t, ...pairs) {
  const restores = pairs.map(([obj, ov]) => stub(obj, ov));
  t.after(() => restores.forEach((r) => r()));
}

const sample = {
  id: 4,
  provider_id: 9,
  client_id: 50,
  request_id: 12,
  rating: 5,
  comment: 'Très bien',
  provider_response: null,
  provider_response_date: null,
  created_at: '2026-12-01',
  updated_date: '2026-12-01',
};

test.beforeEach(() => {
  sqlHandler = () => [];
});

test('reviews GET liste : un client sans filtre ne voit que ses avis', async (t) => {
  let captured = null;
  withStubs(t, [Review, {
    findAll: async (opts) => { captured = opts; return [sample]; },
  }]);
  const req = { query: { client_id: '999' }, user: { id: 50, role: 'client' } };
  const res = createMockRes();

  await reviewController.getAll(req, res);

  assert.equal(res.statusCode, 200);
  assert.equal(String(captured.filters.client_id), '50');
  assert.equal(res.body[0].request_id, 12);
});

test('reviews GET liste : un tiers qui lit les avis d’un prestataire ne voit ni client_id ni request_id', async (t) => {
  sqlHandler = (norm, params) => {
    if (norm.includes('FROM providers WHERE user_id = ?') && Number(params[0]) === 77) return [{ id: 5 }];
    return [];
  };
  withStubs(t, [Review, { findAll: async () => [sample] }]);
  const req = { query: { provider_id: '9' }, user: { id: 77, role: 'provider' } };
  const res = createMockRes();

  await reviewController.getAll(req, res);

  assert.equal(res.statusCode, 200);
  assert.equal(res.body[0].comment, 'Très bien');
  assert.equal(res.body[0].client_id, undefined);
  assert.equal(res.body[0].request_id, undefined);
});

test('reviews GET liste : un client ne lit pas les avis d’une demande qui n’est pas la sienne', async (t) => {
  sqlHandler = (norm) => {
    if (norm.includes('client_email, client_id FROM service_requests')) return [{ client_id: 50, client_email: null }];
    return [];
  };
  let findCalled = false;
  withStubs(t, [Review, { findAll: async () => { findCalled = true; return [sample]; } }]);
  const req = { query: { request_id: '12' }, user: { id: 88, role: 'client' } };
  const res = createMockRes();

  await reviewController.getAll(req, res);

  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body, []);
  assert.equal(findCalled, false);
});

test('reviews GET /:id : un tiers ne voit pas le lien vers la demande', async (t) => {
  withStubs(t, [Review, { findById: async () => sample }]);
  const req = { params: { id: 4 }, user: { id: 88, role: 'client' } };
  const res = createMockRes();

  await reviewController.getOne(req, res);

  assert.equal(res.statusCode, 200);
  assert.equal(res.body.rating, 5);
  assert.equal(res.body.client_id, undefined);
  assert.equal(res.body.request_id, undefined);
});

test('reviews GET /:id : l’auteur relit son avis avec la demande', async (t) => {
  withStubs(t, [Review, { findById: async () => sample }]);
  const req = { params: { id: 4 }, user: { id: 50, role: 'client' } };
  const res = createMockRes();

  await reviewController.getOne(req, res);

  assert.equal(res.statusCode, 200);
  assert.equal(res.body.client_id, 50);
  assert.equal(res.body.request_id, 12);
});

test('reviews GET liste : un admin garde la liste complète', async (t) => {
  withStubs(t, [Review, { findAll: async () => [sample] }]);
  const req = { query: {}, user: { id: 1, role: 'admin' } };
  const res = createMockRes();

  await reviewController.getAll(req, res);

  assert.equal(res.statusCode, 200);
  assert.equal(res.body[0].client_id, 50);
  assert.equal(res.body[0].request_id, 12);
});

test('reviews GET liste : le prestataire assigné lit les avis de sa demande', async (t) => {
  sqlHandler = (norm, params) => {
    if (norm.includes('FROM providers WHERE user_id = ?') && Number(params[0]) === 7) return [{ id: 9 }];
    return [];
  };
  withStubs(
    t,
    [Review, { findAll: async () => [sample] }],
    [ServiceRequest, { findById: async () => ({ id: 12, provider_id: 9 }) }],
  );
  const req = { query: { request_id: '12' }, user: { id: 7, role: 'provider' } };
  const res = createMockRes();

  await reviewController.getAll(req, res);

  assert.equal(res.statusCode, 200);
  assert.equal(res.body[0].request_id, 12);
});
