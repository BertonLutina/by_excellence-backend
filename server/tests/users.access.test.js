process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret';

const test = require('node:test');
const assert = require('node:assert/strict');
const jwt = require('jsonwebtoken');

const db = require('../db/db');
db.executeSQL = async (sql) => {
  const query = String(sql).replace(/\s+/g, ' ');
  if (query.includes('SELECT status FROM clients')) return [{ status: 'active' }];
  return [];
};

const userController = require('../controllers/userController');
const { JWT_SECRET } = require('../../constants/constant');

function tokenFor(user) {
  return jwt.sign(user, JWT_SECRET || process.env.JWT_SECRET);
}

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

async function runRoute(router, method, path, { token, query } = {}) {
  const routeLayer = router.stack.find((layer) => layer.route?.path === path && layer.route.methods[method]);
  assert.ok(routeLayer, `${method.toUpperCase()} ${path} route exists`);
  const req = {
    headers: { ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: {},
    params: {},
    query: query || {},
  };
  const res = createMockRes();
  const handlers = routeLayer.route.stack.map((layer) => layer.handle);
  let idx = 0;
  const next = async () => {
    const handler = handlers[idx];
    idx += 1;
    if (!handler || res.body) return;
    await handler(req, res, next);
  };
  await next();
  return res;
}

test('GET /users is admin-only at the route', async () => {
  const originalList = userController.list;
  let listCalled = 0;
  userController.list = async (req, res) => {
    listCalled += 1;
    return res.json([]);
  };

  delete require.cache[require.resolve('../routes/users')];
  const router = require('../routes/users');

  try {
    const anonymous = await runRoute(router, 'get', '/');
    assert.equal(anonymous.statusCode, 401);
    assert.equal(listCalled, 0);

    const client = await runRoute(router, 'get', '/', {
      token: tokenFor({ id: 10, role: 'client' }),
    });
    assert.equal(client.statusCode, 403);
    assert.equal(listCalled, 0);

    const provider = await runRoute(router, 'get', '/', {
      token: tokenFor({ id: 11, role: 'provider' }),
      query: { role: 'admin' },
    });
    assert.equal(provider.statusCode, 403);
    assert.equal(listCalled, 0);

    const admin = await runRoute(router, 'get', '/', {
      token: tokenFor({ id: 1, role: 'admin' }),
    });
    assert.equal(admin.statusCode, 200);
    assert.equal(listCalled, 1);
  } finally {
    userController.list = originalList;
  }
});
