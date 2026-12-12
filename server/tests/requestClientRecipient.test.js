const test = require('node:test');
const assert = require('node:assert/strict');

/** clients.id -> user_id, and each user's e-mail. */
const clients = { 4: 30, 30: 99, 12: 50 };
const emails = { 30: 'alex@example.test', 99: 'autre@example.test', 50: 'ancien@example.test' };
const inserted = [];

const db = require('../db/db');
db.executeSQL = async (sql, params) => {
  const query = String(sql).replace(/\s+/g, ' ');
  const n = Number(params?.[0]);
  if (query.includes('user_id FROM clients WHERE user_id = ?')) return Object.values(clients).includes(n) ? [{ user_id: n }] : [];
  if (query.includes('user_id FROM clients WHERE id = ?')) return clients[n] ? [{ user_id: clients[n] }] : [];
  if (query.includes('email FROM users WHERE id = ?')) return [{ email: emails[n] }];
  if (query.includes('INSERT INTO notifications')) { inserted.push(n); return { insertId: 1 }; }
  return [];
};
require('../utils/inAppNotificationPreferences').userWantsInApp = async () => true;

const { resolveClientUserId } = require('../utils/requestClient');

test('un identifiant qui existe aussi comme numéro de fiche client désigne bien le bon compte', async () => {
  // 30 est le compte d'Alex ; la fiche n°30 appartient à un autre.
  assert.equal(await resolveClientUserId({ client_id: 30, client_email: 'alex@example.test' }), 30);
  assert.equal(await resolveClientUserId({ client_id: 30 }), 30);
});

test('une ancienne demande qui porte le numéro de fiche retrouve son client', async () => {
  assert.equal(await resolveClientUserId({ client_id: 12, client_email: 'ancien@example.test' }), 50);
  // L'ancien numéro tombe aussi sur un compte : l'adresse de la demande tranche.
  assert.equal(await resolveClientUserId({ client_id: 30, client_email: 'autre@example.test' }), 99);
});

test('sans fiche, on garde l’identifiant ; sans client, personne', async () => {
  assert.equal(await resolveClientUserId({ client_id: 7 }), 7);
  assert.equal(await resolveClientUserId({ client_id: null }), null);
});

test('la notification de paiement part au client de la demande', async () => {
  const ServiceRequest = require('../models/ServiceRequest');
  ServiceRequest.findById = async () => ({ id: 5, client_id: 30, client_email: 'alex@example.test', provider_id: null });
  const { notifyInstallmentPaid } = require('../services/notificationService');
  await notifyInstallmentPaid({ id: 9, request_id: 5, amount: 10, installment_index: 1, installment_total: 3 });
  assert.deepEqual(inserted, [30]);
});
