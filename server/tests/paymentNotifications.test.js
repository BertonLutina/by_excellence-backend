const test = require('node:test');
const assert = require('node:assert/strict');

// Remplacés avant de charger le service : il capture ses dépendances.
const db = require('../db/db');
db.executeSQL = async () => [];
const notifications = require('../services/notificationService');
const sent = [];
notifications.notifyRequestStatusChange = async (id, status) => { sent.push(['statut', id, status]); };
notifications.notifyInstallmentPaid = async (payment) => { sent.push(['tranche', payment.id]); };
require('../services/invoicePdfService').ensurePaymentInvoiceStored = async () => ({ ok: true });
require('../services/paymentCommissionService').commissionFieldsForPaidTransition = async () => ({});

const Payment = require('../models/Payment');
const ServiceRequest = require('../models/ServiceRequest');
const { markPaymentPaid } = require('../services/paymentPostProcessService');

let payment;
let requestStatus;
/** Ce que les triggers MySQL font pendant l'UPDATE du paiement. */
let trigger;
Payment.findById = async () => ({ ...payment });
Payment.update = async (id, patch) => { Object.assign(payment, patch); if (trigger) requestStatus = trigger; };
Payment.findAll = async ({ filters }) =>
  filters.type ? [{ id: 99 }] : [{ ...payment }, { id: 10, type: 'installment', status: 'pending' }];
Payment.create = async () => {};
ServiceRequest.findById = async () => ({ id: 5, status: requestStatus });
ServiceRequest.update = async (id, patch) => { requestStatus = patch.status; };

const pay = async (type, before, byTrigger, options) => {
  sent.length = 0;
  payment = { id: 8, request_id: 5, type, status: 'pending', installment_index: 1, installment_total: 3 };
  requestStatus = before;
  trigger = byTrigger;
  await markPaymentPaid(8, options);
};

test('l’acompte est annoncé même si la base a déjà changé le statut', async () => {
  await pay('deposit', 'offer_accepted', 'deposit_paid', { test: true });
  assert.deepEqual(sent, [['statut', 5, 'deposit_paid']]);
});

test('le solde est annoncé, par le webhook Stripe aussi', async () => {
  await pay('final', 'deposit_paid', 'completed', { fromWebhook: true });
  assert.deepEqual(sent, [['tranche', 8]]);
  // L'argent est gardé : la demande attend la prestation, quoi qu'ait écrit la base.
  assert.equal(requestStatus, 'date_confirmed');
});

test('une tranche qui ne change pas le statut est annoncée aussi', async () => {
  await pay('installment', 'deposit_paid', null, { test: true });
  assert.deepEqual(sent, [['tranche', 8]]);
  await pay('installment', 'deposit_paid', null, { fromWebhook: true });
  assert.deepEqual(sent, [['tranche', 8]]);
});
