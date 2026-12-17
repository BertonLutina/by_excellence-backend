const test = require('node:test');
const assert = require('node:assert/strict');
const zlib = require('node:zlib');

const db = require('../db/db');
db.executeSQL = async () => [];

const Payment = require('../models/Payment');
const ServiceRequest = require('../models/ServiceRequest');
const Offer = require('../models/Offer');
const Client = require('../models/Client');
const User = require('../models/User');
const Provider = require('../models/Provider');
const { buildInvoiceDataUrl, generateInvoicePdfForPayment } = require('../services/invoicePdfService');

/** The raw PDF and the words drawn on its pages. */
function read(dataUrl) {
  const raw = Buffer.from(dataUrl.split(',')[1], 'base64').toString('latin1');
  let text = '';
  for (const [, body] of raw.matchAll(/stream\r?\n([\s\S]*?)\r?\nendstream/g)) {
    let content;
    try { content = zlib.inflateSync(Buffer.from(body, 'latin1')).toString('latin1'); } catch { continue; }
    for (const [, word] of content.matchAll(/\(((?:\\.|[^\\)])*)\) Tj/g)) text += `${word.replace(/\\(.)/g, '$1')}\n`;
  }
  return { raw, text };
}

const payment = { id: 8, request_id: 5, offer_id: 5, type: 'deposit', amount: '345.00', status: 'paid', paid_date: '2026-12-12', payment_method: 'card', production: 1 };
const request = { id: 5, client_id: 30, client_name: 'Alex Martin', client_email: 'alex@example.test', provider_name: 'Prestataire Exemple', service_description: 'Site web et logo' };
const offer = { total_amount: 1150, commission_mode: 'on_top', items: [{ label: 'Site web', price: 600 }, { label: 'Logo', price: 400 }] };
const company = { id: 4, user_id: 30, company_name: 'Studio Exemple SRL', vat_number: 'BE0123456789', billing_address: 'Rue Haute 1, 1000 Bruxelles' };

test('la facture porte le logo, l’identité et l’adresse de By Excellence', async () => {
  const { raw, text } = read(await buildInvoiceDataUrl(payment, request, offer, { client: company }));
  assert.match(raw, /\/Subtype \/Image/);
  for (const wanted of ['Nieuwstraat 19', '9552 Borsbeke', 'BE 1029.915.811', 'FACTURE', 'FAC-8', 'Site web', 'Commission plateforme', '1 150,00']) {
    assert.ok(text.includes(wanted), `manque : ${wanted}`);
  }
});

test('une société voit le montant hors TVA, la TVA à 21 % et le total', async () => {
  const { text } = read(await buildInvoiceDataUrl(payment, request, offer, { client: company }));
  for (const wanted of ['Studio Exemple SRL', 'BE0123456789', 'Total HT', '285,12', 'TVA 21 %', '59,88', 'Total TTC payé', '345,00']) {
    assert.ok(text.includes(wanted), `manque : ${wanted}`);
  }
});

test('la prestation est au nom de la société, pas de la personne', async () => {
  const named = { ...request, provider_name: 'Berton Lutina Mulamba' };
  const provider = {
    company_name: 'Atelier Lumiere SRL',
    display_name: 'Berton Lutina Mulamba',
    vat_number: 'BE0771751103',
    siret: '0771751103',
  };
  const { text } = read(await buildInvoiceDataUrl(payment, named, offer, { provider }));
  assert.ok(text.includes('Atelier Lumiere SRL'));
  assert.ok(!text.includes('Berton Lutina Mulamba'));
  assert.ok(text.includes('TVA : BE0771751103') && text.includes('BCE : 0771751103'));
});

test('un particulier ne voit que le total, TVA comprise', async () => {
  const { text } = read(await buildInvoiceDataUrl(payment, request, offer, {}));
  assert.ok(text.includes('Total payé (TVA comprise)'));
  assert.ok(!text.includes('Total HT'));
});

test('une longue offre passe sur une deuxième page sans rien perdre', async () => {
  const items = Array.from({ length: 60 }, (_, i) => ({ label: `Poste ${i + 1}`, price: 10 }));
  const { raw, text } = read(await buildInvoiceDataUrl(payment, request, { total_amount: 600, items }, {}));
  assert.ok((raw.match(/\/Type \/Page\b/g) || []).length >= 2);
  assert.ok(text.includes('Poste 60') && text.includes('Total payé (TVA comprise)'));
});

Payment.findById = async () => ({ ...payment, invoice_url: 'https://example.test/uploads/absent.pdf' });
ServiceRequest.findById = async () => request;
Offer.findById = async () => offer;
Provider.findById = async () => null;
// client_id holds a user id; an unrelated client happens to have it as row id.
Client.findByUserId = async (id) => (id === 30 ? company : null);
Client.findById = async (id) => (id === 30 ? { id: 30, user_id: 99, company_name: 'Autre Société' } : null);
User.findById = async (id) => ({ id, email: id === 30 ? 'alex@example.test' : 'autre@example.test' });

test('le téléchargement donne le PDF lui-même, au bon client seulement', async () => {
  const mine = await generateInvoicePdfForPayment(8, { user: { id: 30, role: 'client' } });
  assert.equal(mine.ok, true);
  assert.match(mine.url, /^data:application\/pdf/);
  const { text } = read(mine.url);
  assert.ok(text.includes('Studio Exemple SRL') && !text.includes('Autre Société'));

  const other = await generateInvoicePdfForPayment(8, { user: { id: 99, role: 'client' } });
  assert.equal(other.code, 403);
});
