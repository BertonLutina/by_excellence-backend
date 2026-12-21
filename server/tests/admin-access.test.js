'use strict';

/** Admins « rois » et pages autorisées : droits relus en base, CRUD réservé aux rois, rois protégés. */

process.env.JWT_SECRET = 'test-secret-for-admin-access-xxxxxxxxxxxxx';
process.env.SUPER_ADMIN_EMAILS = 'roi@example.com, Reine@Example.com';

const test = require('node:test');
const assert = require('node:assert/strict');

const db = require('../db/db');
let rows = {};
db.executeSQL = async (sql, params = []) => {
  if (/FROM users u LEFT JOIN admins a/.test(sql)) return rows[params[0]] ? [rows[params[0]]] : [];
  if (/FROM admins a LEFT JOIN users u ON u.id = a.user_id WHERE a.id = \?/.test(sql)) return rows['a' + params[0]] ? [rows['a' + params[0]]] : [];
  return [];
};

const { cleanPermissions, parsePermissions, isSuperAdminEmail, ADMIN_PERMISSIONS } = require('../utils/adminAccess');
const { requireAdminPermission, requireSuperAdmin } = require('../middleware/adminPermission');
const ctrl = require('../controllers/adminController');

const mkRes = () => { const r = { statusCode: 200, body: undefined }; r.status = (c) => { r.statusCode = c; return r; }; r.json = (b) => { r.body = b; return r; }; return r; };
const run = async (mw, user) => { const res = mkRes(); let passed = false; await mw({ user }, res, () => { passed = true; }); return { passed, res }; };

test('adresses des rois : insensible à la casse et aux espaces', () => {
  assert.equal(isSuperAdminEmail('ROI@example.com'), true);
  assert.equal(isSuperAdminEmail('reine@example.com'), true);
  assert.equal(isSuperAdminEmail('autre@example.com'), false);
  assert.equal(isSuperAdminEmail(''), false);
});

test('permissions : seules les pages connues, sans doublon ; format invalide refusé', () => {
  assert.deepEqual(cleanPermissions(['clients', 'clients', 'payments']), ['clients', 'payments']);
  assert.equal(cleanPermissions(['admins']), null);
  assert.equal(cleanPermissions('clients'), null);
  assert.equal(cleanPermissions([1]), null);
  assert.deepEqual(cleanPermissions(undefined), []);
  assert.deepEqual(parsePermissions('["clients","nimporte"]'), ['clients']);
  assert.deepEqual(parsePermissions('pas du json'), []);
  assert.ok(ADMIN_PERMISSIONS.includes('payments'));
});

test('un admin normal n’a que ses pages ; un roi a tout ; un non-admin rien', async () => {
  rows = {
    1: { email: 'roi@example.com', permissions: null },
    2: { email: 'simple@example.com', permissions: '["clients"]' },
    3: { email: 'vide@example.com', permissions: null },
  };
  assert.equal((await run(requireAdminPermission('payments'), { id: 1, role: 'admin' })).passed, true);
  assert.equal((await run(requireAdminPermission('clients'), { id: 2, role: 'admin' })).passed, true);
  const denied = await run(requireAdminPermission('payments'), { id: 2, role: 'admin' });
  assert.equal(denied.passed, false);
  assert.equal(denied.res.statusCode, 403);
  assert.equal((await run(requireAdminPermission('clients'), { id: 3, role: 'admin' })).passed, false);
  assert.equal((await run(requireAdminPermission('clients'), { id: 5, role: 'client' })).passed, false);
  assert.equal((await run(requireSuperAdmin, { id: 1, role: 'admin' })).passed, true);
  assert.equal((await run(requireSuperAdmin, { id: 2, role: 'admin' })).passed, false);
});

test('un rôle d’admin dans le jeton ne suffit pas : l’e-mail est relu en base', async () => {
  rows = { 7: { email: 'faux@example.com', permissions: null } };
  assert.equal((await run(requireSuperAdmin, { id: 7, role: 'admin', email: 'roi@example.com' })).passed, false);
});

test('les rois et soi-même ne peuvent être ni modifiés, ni bloqués, ni supprimés', async () => {
  rows = {
    a10: { id: 10, user_id: 1, email: 'roi@example.com', full_name: 'Roi', status: 'active', permissions: null },
    a11: { id: 11, user_id: 2, email: 'moi@example.com', full_name: 'Moi', status: 'active', permissions: null },
  };
  for (const [fn, body] of [['update', { permissions: ['clients'] }], ['updateStatus', { status: 'inactive' }], ['remove', {}]]) {
    const res = mkRes();
    await ctrl[fn]({ params: { id: 10 }, body, user: { id: 2 } }, res);
    assert.equal(res.statusCode, 403, `${fn} sur un roi`);
  }
  for (const fn of ['updateStatus', 'remove']) {
    const res = mkRes();
    await ctrl[fn]({ params: { id: 11 }, body: { status: 'inactive' }, user: { id: 2 } }, res);
    assert.equal(res.statusCode, 403, `${fn} sur soi-même`);
  }
});

test('création d’admin : pages invalides et e-mail invalide refusés', async () => {
  let res = mkRes();
  await ctrl.create({ body: { email: 'a@b.co', permissions: ['admins'] } }, res);
  assert.equal(res.statusCode, 400);
  res = mkRes();
  await ctrl.create({ body: { email: 'pas-un-email', permissions: [] } }, res);
  assert.equal(res.statusCode, 400);
});
