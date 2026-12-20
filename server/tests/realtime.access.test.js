process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret-for-realtime-0123456789';

const test = require('node:test');
const assert = require('node:assert/strict');
const jwt = require('jsonwebtoken');

let accountStatus = 'active';
const db = require('../db/db');
db.executeSQL = async (sql) => {
  const query = String(sql).replace(/\s+/g, ' ');
  if (query.includes('SELECT status FROM')) return [{ status: accountStatus }];
  return [];
};

const { JWT_SECRET } = require('../../constants/constant');
const realtime = require('../routes/realtime');

function tokenFor(user) {
  return jwt.sign(user, JWT_SECRET || process.env.JWT_SECRET);
}

function createMockRes() {
  return {
    statusCode: 200,
    body: null,
    headers: {},
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    },
    setHeader(name, value) {
      this.headers[name] = value;
    },
    write() {},
    flushHeaders() {},
  };
}

async function runSse({ token, query } = {}) {
  const routeLayer = realtime.stack.find((layer) => layer.route?.path === '/sse' && layer.route.methods.get);
  assert.ok(routeLayer, 'GET /sse route exists');
  const closeHandlers = [];
  const req = {
    headers: { ...(token ? { authorization: `Bearer ${token}` } : {}) },
    query: query || {},
    on(event, handler) {
      if (event === 'close') closeHandlers.push(handler);
    },
  };
  const res = createMockRes();
  await routeLayer.route.stack[0].handle(req, res);
  for (const handler of closeHandlers) handler();
  return res;
}

test('SSE refuses a JWT passed in the query string', async () => {
  const res = await runSse({ query: { token: tokenFor({ id: 7, role: 'client' }) } });
  assert.equal(res.statusCode, 401);
});

test('SSE accepts Authorization and rejects a disabled account', async () => {
  accountStatus = 'active';
  const ok = await runSse({ token: tokenFor({ id: 7, role: 'provider' }) });
  assert.equal(ok.statusCode, 200);
  assert.equal(ok.headers['Content-Type'], 'text/event-stream');

  accountStatus = 'inactive';
  const blocked = await runSse({ token: tokenFor({ id: 7, role: 'provider' }) });
  assert.equal(blocked.statusCode, 401);
  assert.equal(blocked.body.code, 'ACCOUNT_DISABLED');
  accountStatus = 'active';
});
