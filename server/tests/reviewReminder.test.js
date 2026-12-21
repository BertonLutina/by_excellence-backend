'use strict';

/** Rappel d'avis : un seul rappel par mission terminée, jamais si déjà noté, jamais sans compte client. */

process.env.JWT_SECRET = 'test-secret-for-review-reminder-xxxxxxxx';

const test = require('node:test');
const assert = require('node:assert/strict');

const db = require('../db/db');
const inserted = [];
let candidates = [];
let alreadyReminded = new Set();
db.executeSQL = async (sql, params = []) => {
  const s = String(sql).replace(/\s+/g, ' ').trim();
  if (s.startsWith('SELECT r.id, r.client_id')) return candidates;
  if (s.includes("type = 'review_reminder'")) return alreadyReminded.has(params[1]) ? [{ ok: 1 }] : [];
  if (s.startsWith('SELECT user_id FROM clients WHERE user_id')) return [{ user_id: 20 }];
  if (s.startsWith('SELECT user_id FROM clients WHERE id')) return [];
  return [];
};

const notifications = require('../services/notificationService');
notifications.insertNotification = async (userId, data) => { inserted.push({ userId, ...data }); return { id: 1 }; };

const { sendReviewReminders, SQL_CANDIDATES } = require('../services/reviewReminderService');

test('la requête exclut les missions déjà notées et limite la fenêtre à 14 jours', () => {
  assert.match(SQL_CANDIDATES, /status = 'completed'/);
  assert.match(SQL_CANDIDATES, /NOT EXISTS \(SELECT 1 FROM reviews v WHERE v\.request_id = r\.id\)/);
  assert.match(SQL_CANDIDATES, /INTERVAL 14 DAY/);
});

test('un rappel par mission, pas de doublon, adressé au client', async () => {
  inserted.length = 0;
  candidates = [{ id: 5, client_id: 20, provider_name: 'Mufi' }, { id: 6, client_id: 20, provider_name: 'Zola' }];
  alreadyReminded = new Set([6]);
  const r = await sendReviewReminders();
  assert.equal(r.sent, 1);
  assert.equal(inserted.length, 1);
  assert.equal(inserted[0].userId, 20);
  assert.equal(inserted[0].type, 'review_reminder');
  assert.deepEqual(inserted[0].payload, { request_id: 5 });
  assert.match(inserted[0].body, /Mufi/);
});
