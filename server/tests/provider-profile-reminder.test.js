'use strict';

process.env.JWT_SECRET = 'test-secret-for-profile-reminder-xxxxxxxxxxx';
const test = require('node:test');
const assert = require('node:assert/strict');

const db = require('../db/db');
db.executeSQL = async () => [];
const Provider = require('../models/Provider');
const User = require('../models/User');
const mailer = require('../utils/mailer');

let sent = [];
mailer.isMailConfigured = () => true;
mailer.sendMail = async (m) => { sent.push(m); };

const complete = { id: 1, user_id: 11, display_name: 'Complet', profession: 'DJ', bio: 'x', city: 'Gand', photo_url: '/a.jpg', vat_number: 'BE1', siret: '1' };
const half = { id: 2, user_id: 12, display_name: 'Moitié <b>', profession: 'Not specified', bio: '', city: 'Gand', photo_url: null, vat_number: '', siret: '' };
const rows = [complete, half, { ...half, id: 3, user_id: 13, status: 'inactive' }];
Provider.findById = async (id) => rows.find((r) => r.id === Number(id)) || null;
Provider.findAll = async () => rows;
User.findById = async (id) => ({ id, email: `u${id}@example.com`, full_name: 'N' });

const svc = require('../services/providerProfileReminderService');

test('éléments manquants : métier non précisé, bio, photo, TVA, BCE', () => {
  assert.deepEqual(svc.missingProfileItems(complete), []);
  const m = svc.missingProfileItems(half);
  for (const k of ['métier', 'présentation', 'photo', 'TVA', 'BCE']) assert.ok(m.some((x) => x.includes(k)), k);
  assert.ok(!m.some((x) => x.includes('ville')));
});

test('profil complet : aucun e-mail ; profil incomplet : e-mail avec la liste, nom échappé', async () => {
  sent = [];
  const none = await svc.sendProfileReminder(1);
  assert.equal(none.ok, false);
  assert.equal(sent.length, 0);
  const ok = await svc.sendProfileReminder(2);
  assert.equal(ok.ok, true);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to, 'u12@example.com');
  assert.ok(sent[0].html.includes('Finaliser mon profil'));
  assert.ok(!sent[0].html.includes('<b>'), 'nom échappé');
});

test('relance groupée : seulement les incomplets actifs, pas deux fois en 24 h', async () => {
  sent = [];
  svc._lastSent.clear();
  const first = await svc.sendBulkProfileReminders();
  assert.equal(first.sent, 1); // le n°2 ; le n°3 est inactif, le n°1 est complet
  assert.equal(sent.length, 1);
  const second = await svc.sendBulkProfileReminders();
  assert.equal(second.sent, 0);
  assert.equal(second.skipped, 1);
  // Clic explicite sur un seul profil : ignore le délai.
  assert.equal((await svc.sendProfileReminder(2, { force: true })).ok, true);
});

test('e-mail non configuré : rien n’est envoyé et l’erreur est claire', async () => {
  svc._lastSent.clear();
  mailer.isMailConfigured = () => false;
  const r = await svc.sendProfileReminder(2);
  assert.equal(r.code, 503);
  mailer.isMailConfigured = () => true;
});
