const test = require('node:test');
const assert = require('node:assert/strict');

const db = require('../db/db');
db.executeSQL = async () => [];
const Payment = require('../models/Payment');
const ServiceRequest = require('../models/ServiceRequest');
const { serviceDayReached } = require('../utils/escrowHold');
const { reopenIfMoneyHeld } = require('../services/requestCompletionService');

const request = { preferred_date: '2026-12-13' };

test('le jour de la prestation commence à minuit en Belgique, pas à minuit UTC', () => {
  assert.equal(serviceDayReached(request, new Date('2026-12-12T22:59:00Z')), false); // 23:59 à Bruxelles
  assert.equal(serviceDayReached(request, new Date('2026-12-12T23:17:00Z')), true); // 00:17 le 13
});

async function reopen(status, escrow) {
  const written = [];
  ServiceRequest.findById = async () => ({ id: 6, status });
  ServiceRequest.update = async (id, data) => { written.push(data.status); };
  Payment.findAll = async () => [{ status: 'paid', escrow_status: escrow }];
  await reopenIfMoneyHeld(6);
  return written;
}

test('une demande marquée « terminée » alors que l’argent est gardé est rouverte', async () => {
  assert.deepEqual(await reopen('completed', 'held'), ['date_confirmed']);
  assert.deepEqual(await reopen('completed', 'disputed'), ['date_confirmed']);
});

test('une demande libérée, ou pas terminée, reste comme elle est', async () => {
  assert.deepEqual(await reopen('completed', 'released'), []);
  assert.deepEqual(await reopen('completed', null), []);
  assert.deepEqual(await reopen('deposit_paid', 'held'), []);
});

test('l’enregistrement de la facture rouvre la demande si la base l’a refermée', () => {
  const source = require('node:fs').readFileSync(require.resolve('../services/invoicePdfService'), 'utf8');
  assert.match(source, /Payment\.update\(payment\.id, \{ invoice_url: publicUrl \}\);\s*await reopenIfMoneyHeld\(payment\.request_id\)/);
});
