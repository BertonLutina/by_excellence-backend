'use strict';

/**
 * Fil de réalisations (/api/posts) : propriété, rôles, validation des médias, SQL paramétré.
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

const ctrl = require('../controllers/postController');

function createMockRes() {
  return {
    statusCode: 200,
    body: null,
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.body = payload; return this; },
  };
}

const PROVIDER_USER = { id: 7, role: 'provider' };
const OTHER_PROVIDER_USER = { id: 8, role: 'provider' };
const CLIENT_USER = { id: 20, role: 'client' };
const ADMIN_USER = { id: 1, role: 'admin' };

/** providers.user_id -> id : 7 -> 70, 8 -> 80. */
function baseHandler(extra = () => undefined) {
  return (sql, params) => {
    const custom = extra(sql, params);
    if (custom !== undefined) return custom;
    if (sql.startsWith('SELECT id FROM providers WHERE user_id')) {
      const map = { 7: 70, 8: 80 };
      return map[params[0]] ? [{ id: map[params[0]] }] : [];
    }
    return [];
  };
}

const POST = { id: 5, provider_id: 70, kind: 'photo', status: 'published', like_count: 0, comment_count: 0 };

test.beforeEach(() => { calls = []; handler = baseHandler(); });

test('create : le prestataire vient du jeton, pas du corps de la requête', async () => {
  handler = baseHandler((sql) => {
    if (sql.startsWith('INSERT INTO provider_posts')) return { insertId: 9 };
    if (sql.startsWith('SELECT * FROM provider_posts')) return [{ ...POST, id: 9 }];
  });
  const res = createMockRes();
  await ctrl.create({ user: PROVIDER_USER, body: { provider_id: 999, title: 'Arche', media_url: '/uploads/a.jpg', kind: 'video' } }, res);
  assert.equal(res.statusCode, 201);
  const insert = calls.find((c) => c.sql.startsWith('INSERT INTO provider_posts'));
  assert.equal(insert.params[0], 70);
  assert.equal(insert.params[1], 'video');
});

test('create : refuse un compte sans profil prestataire', async () => {
  const res = createMockRes();
  await ctrl.create({ user: { id: 99, role: 'provider' }, body: { title: 'x', media_url: '/uploads/a.jpg' } }, res);
  assert.equal(res.statusCode, 403);
});

test('create : refuse les médias dangereux et les titres vides', async () => {
  for (const media_url of ['javascript:alert(1)', 'data:text/html;base64,AAA', 'http://exemple.com/a.jpg', '//evil.com/a.jpg', '', null]) {
    const res = createMockRes();
    await ctrl.create({ user: PROVIDER_USER, body: { title: 'ok', media_url } }, res);
    assert.equal(res.statusCode, 400, String(media_url));
  }
  const res = createMockRes();
  await ctrl.create({ user: PROVIDER_USER, body: { title: '   ', media_url: '/uploads/a.jpg' } }, res);
  assert.equal(res.statusCode, 400);
});

test('update : seul le prestataire propriétaire ou un admin peut modifier', async () => {
  handler = baseHandler((sql) => (sql.startsWith('SELECT * FROM provider_posts') ? [POST] : undefined));
  const other = createMockRes();
  await ctrl.update({ user: OTHER_PROVIDER_USER, params: { id: 5 }, body: { title: 'piraté' } }, other);
  assert.equal(other.statusCode, 403);
  assert.ok(!calls.some((c) => c.sql.startsWith('UPDATE provider_posts SET `title`')));

  const owner = createMockRes();
  await ctrl.update({ user: PROVIDER_USER, params: { id: 5 }, body: { title: 'Nouveau titre', pinned: true } }, owner);
  assert.equal(owner.statusCode, 200);
  const upd = calls.find((c) => c.sql.startsWith('UPDATE provider_posts SET'));
  assert.deepEqual(upd.params, ['Nouveau titre', 1, 5]);

  const admin = createMockRes();
  await ctrl.update({ user: ADMIN_USER, params: { id: 5 }, body: { status: 'hidden' } }, admin);
  assert.equal(admin.statusCode, 200);
});

test('update : les champs sensibles (provider_id, compteurs) sont ignorés', async () => {
  handler = baseHandler((sql) => (sql.startsWith('SELECT * FROM provider_posts') ? [POST] : undefined));
  const res = createMockRes();
  await ctrl.update({ user: PROVIDER_USER, params: { id: 5 }, body: { provider_id: 80, like_count: 99999, title: 'ok' } }, res);
  const upd = calls.find((c) => c.sql.startsWith('UPDATE provider_posts SET'));
  assert.ok(upd);
  assert.ok(!upd.sql.includes('provider_id'));
  assert.ok(!upd.sql.includes('like_count ='));
});

test('remove : un autre prestataire ne peut pas supprimer', async () => {
  handler = baseHandler((sql) => (sql.startsWith('SELECT * FROM provider_posts') ? [POST] : undefined));
  const res = createMockRes();
  await ctrl.remove({ user: OTHER_PROVIDER_USER, params: { id: 5 } }, res);
  assert.equal(res.statusCode, 403);
  assert.ok(!calls.some((c) => c.sql.startsWith('DELETE FROM provider_posts')));
});

test('feed : public, filtré sur publié + prestataire actif, SQL paramétré', async () => {
  handler = baseHandler((sql) => (sql.includes('FROM provider_posts p JOIN providers') ? [{ ...POST, provider_name: 'Éclat', liked: 1, pinned: 0 }] : undefined));
  const res = createMockRes();
  await ctrl.feed({ user: null, query: { limit: '999999', before: '40; DROP TABLE users', category_id: '3' } }, res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.items[0].liked, true);
  assert.equal(res.body.items[0].provider.name, 'Éclat');
  const q = calls.find((c) => c.sql.includes('FROM provider_posts p JOIN providers'));
  assert.match(q.sql, /p\.status = 'published'/);
  assert.match(q.sql, /pr\.status = 'active'/);
  assert.match(q.sql, /LIMIT 50$/);
  assert.ok(!q.sql.includes('DROP'));
  assert.equal(q.params[0], 0);
});

test('byProvider : les posts masqués ne sont visibles que du propriétaire et des admins', async () => {
  handler = baseHandler((sql) => (sql.includes('FROM provider_posts p JOIN providers') ? [] : undefined));
  await ctrl.byProvider({ user: CLIENT_USER, params: { providerId: '70' }, query: {} }, createMockRes());
  assert.match(calls.find((c) => c.sql.includes('JOIN providers')).sql, /p\.status = 'published'/);

  calls = [];
  await ctrl.byProvider({ user: PROVIDER_USER, params: { providerId: '70' }, query: {} }, createMockRes());
  assert.ok(!calls.find((c) => c.sql.includes('JOIN providers')).sql.includes("p.status = 'published'"));

  calls = [];
  await ctrl.byProvider({ user: OTHER_PROVIDER_USER, params: { providerId: '70' }, query: {} }, createMockRes());
  assert.match(calls.find((c) => c.sql.includes('JOIN providers')).sql, /p\.status = 'published'/);

  const bad = createMockRes();
  await ctrl.byProvider({ user: null, params: { providerId: 'abc' }, query: {} }, bad);
  assert.equal(bad.statusCode, 400);
});

test('like : idempotent, compteur recalculé depuis les lignes', async () => {
  handler = baseHandler((sql) => (sql.startsWith('SELECT * FROM provider_posts') ? [{ ...POST, like_count: 3 }] : undefined));
  const res = createMockRes();
  await ctrl.like({ user: CLIENT_USER, params: { id: 5 } }, res);
  assert.equal(res.body.liked, true);
  assert.ok(calls.some((c) => c.sql.startsWith('INSERT IGNORE INTO post_likes')));
  assert.ok(calls.some((c) => c.sql.includes('SELECT COUNT(*) FROM post_likes')));
});

test('like : un post masqué est introuvable pour un client', async () => {
  handler = baseHandler((sql) => (sql.startsWith('SELECT * FROM provider_posts') ? [{ ...POST, status: 'hidden' }] : undefined));
  const res = createMockRes();
  await ctrl.like({ user: CLIENT_USER, params: { id: 5 } }, res);
  assert.equal(res.statusCode, 404);
  assert.ok(!calls.some((c) => c.sql.startsWith('INSERT IGNORE')));
});

test('addComment : texte requis et borné à 500 caractères', async () => {
  handler = baseHandler((sql) => {
    if (sql.startsWith('SELECT * FROM provider_posts')) return [POST];
    if (sql.startsWith('INSERT INTO post_comments')) return { insertId: 3 };
    if (sql.includes('FROM post_comments c JOIN users')) return [{ id: 3, body: 'ok' }];
  });
  const empty = createMockRes();
  await ctrl.addComment({ user: CLIENT_USER, params: { id: 5 }, body: { body: '   ' } }, empty);
  assert.equal(empty.statusCode, 400);

  const long = createMockRes();
  await ctrl.addComment({ user: CLIENT_USER, params: { id: 5 }, body: { body: 'a'.repeat(900) } }, long);
  assert.equal(long.statusCode, 201);
  const ins = calls.find((c) => c.sql.startsWith('INSERT INTO post_comments'));
  assert.equal(ins.params[2].length, 500);
  assert.equal(ins.params[1], CLIENT_USER.id);
});

test('removeComment : auteur, prestataire du post ou admin seulement', async () => {
  const comment = { id: 3, post_id: 5, user_id: 20 };
  handler = baseHandler((sql) => {
    if (sql.startsWith('SELECT * FROM post_comments')) return [comment];
    if (sql.startsWith('SELECT * FROM provider_posts')) return [POST];
  });
  const stranger = createMockRes();
  await ctrl.removeComment({ user: { id: 21, role: 'client' }, params: { commentId: 3 } }, stranger);
  assert.equal(stranger.statusCode, 403);

  for (const user of [CLIENT_USER, PROVIDER_USER, ADMIN_USER]) {
    const res = createMockRes();
    await ctrl.removeComment({ user, params: { commentId: 3 } }, res);
    assert.equal(res.statusCode, 200, user.role);
  }
  const otherProvider = createMockRes();
  await ctrl.removeComment({ user: OTHER_PROVIDER_USER, params: { commentId: 3 } }, otherProvider);
  assert.equal(otherProvider.statusCode, 403);
});

test('routes : lecture publique, écriture protégée par rôle', () => {
  const router = require('../routes/posts');
  const find = (method, path) => router.stack.find((l) => l.route && l.route.path === path && l.route.methods[method]);
  const names = (layer) => layer.route.stack.map((s) => s.name);
  assert.ok(names(find('get', '/feed')).includes('optionalAuth'));
  assert.ok(names(find('post', '/')).includes('authenticate'));
  assert.ok(find('post', '/'));
  assert.ok(names(find('delete', '/:id')).includes('authenticate'));
  assert.ok(names(find('post', '/:id/like')).includes('authenticate'));
});
