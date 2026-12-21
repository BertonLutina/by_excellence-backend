'use strict';

process.env.JWT_SECRET = 'test-secret-for-admin-tags-xxxxxxxxxxxxxxxxx';
const test = require('node:test');
const assert = require('node:assert/strict');

const db = require('../db/db');
let tags = [{ id: 1, slug: 'mariage', label: 'Mariage' }, { id: 2, slug: 'dj', label: 'DJ' }];
let nextId = 3;
db.executeSQL = async (sql, params = []) => {
  if (/^SELECT id, slug, label FROM tags LIMIT/.test(sql)) return tags;
  if (/^INSERT INTO tags/.test(sql)) { tags.push({ id: nextId++, slug: params[0], label: params[1] }); return { affectedRows: 1 }; }
  if (/^SELECT id, slug, label FROM tags WHERE slug/.test(sql)) return tags.filter((t) => t.slug === params[0]);
  if (/^UPDATE tags SET label/.test(sql)) { const t = tags.find((x) => x.id === params[2]); t.label = params[0]; t.slug = params[1]; return { affectedRows: 1 }; }
  if (/^DELETE FROM tags/.test(sql)) { const n = tags.length; tags = tags.filter((t) => t.id !== params[0]); return { affectedRows: n - tags.length }; }
  return [];
};
const ctrl = require('../controllers/tagController');
const res = () => { const r = { code: 200 }; r.status = (c) => { r.code = c; return r; }; r.json = (b) => { r.body = b; return r; }; return r; };

test('création : un doublon (casse, accent, pluriel) est refusé, un nouveau tag est créé', async () => {
  let r = res(); await ctrl.adminCreate({ body: { label: 'mariages' } }, r);
  assert.equal(r.code, 409);
  r = res(); await ctrl.adminCreate({ body: { label: 'Cérémonie' } }, r);
  assert.equal(r.code, 201);
  assert.equal(r.body.slug, 'ceremonie');
  r = res(); await ctrl.adminCreate({ body: { label: ' ' } }, r);
  assert.equal(r.code, 400);
});

test('renommage : refusé s’il devient un autre tag, accepté sinon', async () => {
  let r = res(); await ctrl.adminRename({ params: { id: '2' }, body: { label: 'Mariage' } }, r);
  assert.equal(r.code, 409);
  r = res(); await ctrl.adminRename({ params: { id: '2' }, body: { label: 'Disc-jockey' } }, r);
  assert.equal(r.code, 200);
  r = res(); await ctrl.adminRename({ params: { id: '99' }, body: { label: 'Autre' } }, r);
  assert.equal(r.code, 404);
});

test('suppression : tag supprimé, id inconnu = 404, id invalide = 400', async () => {
  let r = res(); await ctrl.adminRemove({ params: { id: '1' } }, r);
  assert.equal(r.code, 200);
  r = res(); await ctrl.adminRemove({ params: { id: '1' } }, r);
  assert.equal(r.code, 404);
  r = res(); await ctrl.adminRemove({ params: { id: 'x' } }, r);
  assert.equal(r.code, 400);
});

test('routes admin : protégées par le droit « catégories »', () => {
  const router = require('../routes/tags');
  const layer = router.stack.find((l) => l.route && l.route.path === '/admin' && l.route.methods.get);
  assert.ok(layer && layer.route.stack.length >= 4, 'authenticate + requireRole + permission + handler');
});
