const test = require('node:test');
const assert = require('node:assert/strict');

// Tout est remplacé avant de charger le service : il capture ses dépendances.
const db = require('../db/db');
db.executeSQL = async (sql) => {
  const query = String(sql).replace(/\s+/g, ' ');
  if (query.includes("role = 'admin'")) return [{ email: 'admin@example.test' }, { email: 'CLIENT@example.test' }];
  if (query.includes('FROM providers')) return [{ email: 'pro@example.test' }];
  return [];
};
const sent = [];
require('../utils/mailer').sendMail = async (mail) => { sent.push(mail); };
let clientWantsEmail = true;
require('../utils/emailPreferences').emailWantsEmail = async () => clientWantsEmail;
require('../services/invoicePdfService').ensurePaymentInvoiceStored = async () => ({
  ok: true, buffer: Buffer.from('pdf'), filename: 'facture-FAC-8.pdf', invoiceNumber: 'FAC-8',
});

const Payment = require('../models/Payment');
const Offer = require('../models/Offer');
const ServiceRequest = require('../models/ServiceRequest');
const { sendPaymentConfirmationEmail } = require('../services/paymentConfirmationEmail');
const { billingLines } = require('../services/invoicePdfService');

let production = 1;
Payment.findById = async () => ({ id: 8, request_id: 5, offer_id: 5, type: 'deposit', amount: '345.00', status: 'paid', production });
Offer.findById = async () => ({ id: 5, provider_id: 8 });
ServiceRequest.findById = async () => ({ id: 5, provider_id: 8, client_name: 'Alex', client_email: 'client@example.test' });

const to = () => sent.map((mail) => mail.to).sort();
test.beforeEach(() => { sent.length = 0; clientWantsEmail = true; production = 1; });

test('la facture part au client, avec une copie à l’admin et au prestataire', async () => {
  await sendPaymentConfirmationEmail(8);
  assert.deepEqual(to(), ['admin@example.test', 'client@example.test', 'pro@example.test']);
  for (const mail of sent) assert.equal(mail.attachments[0].filename, 'facture-FAC-8.pdf');
  assert.doesNotMatch(sent[0].subject, /TEST/);
});

test('les copies partent même si le client ne veut pas d’e-mail', async () => {
  clientWantsEmail = false;
  await sendPaymentConfirmationEmail(8);
  assert.deepEqual(to(), ['admin@example.test', 'pro@example.test']);
});

test('un paiement de test suit le même envoi, marqué TEST', async () => {
  production = 0;
  await sendPaymentConfirmationEmail(8);
  assert.equal(sent.length, 3);
  for (const mail of sent) assert.match(mail.subject, /^\[TEST\]/);
});

test('une société est facturée à son nom, avec adresse et numéro de TVA', () => {
  assert.deepEqual(
    billingLines(
      { client_name: 'Alex Martin', client_email: 'a@example.test', client_phone: '+32 1' },
      { company_name: 'Studio SRL', billing_address: 'Rue Haute 1\n1000 Bruxelles', vat_number: 'BE0123456789' },
      null,
    ),
    ['Studio SRL', 'Alex Martin', 'Rue Haute 1', '1000 Bruxelles', 'a@example.test', '+32 1', 'TVA : BE0123456789'],
  );
});

test('un particulier sans société garde ses seules coordonnées', () => {
  assert.deepEqual(billingLines({ client_email: 'a@example.test' }, { full_name: 'Alex' }, null), ['Alex', 'a@example.test']);
});
