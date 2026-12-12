const test = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');

// Une vraie base en mémoire : c'est le SQL lui-même qui est vérifié.
const sqlite = new DatabaseSync(':memory:');
sqlite.exec(`
  CREATE TABLE users (id INTEGER, email TEXT);
  CREATE TABLE clients (id INTEGER, user_id INTEGER);
  CREATE TABLE service_requests (id INTEGER, client_id INTEGER, client_email TEXT);
  INSERT INTO users VALUES (30, 'alex@example.test'), (99, 'autre@example.test'), (50, 'ancien@example.test');
  -- La fiche n°30 appartient à un autre que le compte n°30.
  INSERT INTO clients VALUES (4, 30), (30, 99), (12, 50);
  INSERT INTO service_requests VALUES
    (1, 30, 'alex@example.test'),
    (2, 12, 'ancien@example.test'),
    (3, 30, 'autre@example.test'),
    (4, 30, NULL),
    (5, NULL, 'alex@example.test');
`);

const db = require('../db/db');
db.executeSQL = async (sql, params = []) => sqlite.prepare(sql).all(...params);

const { resolveClientUserId, ownedRequestSql } = require('../utils/requestClient');
const { isRequestClient } = require('../utils/entityAccess');

const owned = (userId) => sqlite
  .prepare(`SELECT r.id FROM service_requests r WHERE ${ownedRequestSql('r')} ORDER BY r.id`)
  .all(userId)
  .map((row) => row.id);

test('chaque demande n’apparaît que dans la liste de son propre client', () => {
  assert.deepEqual(owned(30), [1, 4]);
  assert.deepEqual(owned(99), [3]);
  assert.deepEqual(owned(50), [2]);
});

test('un autre client ne peut plus ouvrir la demande à cause d’un numéro en double', async () => {
  assert.equal(await isRequestClient(1, 30), true);
  assert.equal(await isRequestClient(1, 99), false);
  assert.equal(await isRequestClient(3, 99), true);
  assert.equal(await isRequestClient(3, 30), false);
  assert.equal(await isRequestClient(5, 30), false);
});

test('la liste et la vérification à l’unité disent la même chose', async () => {
  const requests = sqlite.prepare('SELECT * FROM service_requests').all();
  for (const userId of [30, 99, 50]) {
    const oneByOne = [];
    for (const request of requests) {
      if ((await resolveClientUserId(request)) === userId) oneByOne.push(request.id);
    }
    assert.deepEqual(oneByOne, owned(userId));
  }
});
