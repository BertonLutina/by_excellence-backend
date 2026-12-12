const { isTestPayment } = require('../utils/paymentTestMode');
const { reopenIfMoneyHeld } = require('./requestCompletionService');
const fs = require('fs');
const path = require('path');
const { jsPDF } = require('jspdf');
const Payment = require('../models/Payment');
const ServiceRequest = require('../models/ServiceRequest');
const Offer = require('../models/Offer');
const { lineAmount } = require('../utils/offerFinancials');

function parseOfferItems(items) {
  if (!items) return [];
  if (Array.isArray(items)) return items;
  if (typeof items === 'string') {
    try {
      const v = JSON.parse(items);
      return Array.isArray(v) ? v : [];
    } catch {
      return [];
    }
  }
  return [];
}

function loadBrandLogoDataUrl() {
  const candidates = [
    path.join(__dirname, '../../public/logo_embelle.png'),
    path.join(__dirname, '../../../by-excellence/public/logo_embelle.png'),
  ];
  for (const file of candidates) {
    try {
      if (fs.existsSync(file)) {
        const buf = fs.readFileSync(file);
        return `data:image/png;base64,${buf.toString('base64')}`;
      }
    } catch {
      /* try next */
    }
  }
  return null;
}

/** The "billed to" block: company first when there is one. */
function billingLines(request, client, clientUser) {
  const clean = (value) => String(value || '').trim();
  return [
    clean(client?.company_name),
    clean(request.client_name || client?.full_name || clientUser?.full_name),
    ...clean(client?.billing_address).split(/\r?\n/).map((line) => line.trim()),
    clean(request.client_email || clientUser?.email),
    clean(request.client_phone || client?.phone),
    clean(client?.vat_number) ? `TVA : ${clean(client.vat_number)}` : '',
  ].filter(Boolean);
}

const SELLER = {
  name: 'By Excellence AS',
  address: ['Nieuwstraat 19', '9552 Borsbeke (Herzele), Belgique'],
  vat: 'BE 1029.915.811',
  email: 'info@byexcellence-as.com',
  site: 'byexcellence-as.com',
};
/** Prices are taken as VAT included: the invoice never changes what was paid. */
const VAT_RATE_PERCENT = 21;

const NAVY = [10, 10, 92];
const GREY = [105, 105, 115];
const INK = [30, 30, 35];
const LINE = [218, 218, 224];
const PAGE = { width: 210, margin: 18, bottom: 268 };
const RIGHT = PAGE.width - PAGE.margin;

/** 1150 -> "1 150,00 €". Helvetica has no narrow no-break space, so no toLocaleString. */
function money(value) {
  const [whole, cents] = Number(value || 0).toFixed(2).split('.');
  return `${whole.replace(/\B(?=(\d{3})+$)/g, ' ')},${cents} €`;
}

const day = (value) => (value ? new Date(value) : new Date()).toLocaleDateString('fr-FR');

const METHODS = { card: 'Carte', cash: 'Espèces', bank_transfer: 'Virement' };

function paymentLabel(payment) {
  if (payment.type === 'deposit') return 'Acompte';
  if (payment.type === 'installment') return `Tranche ${payment.installment_index}/${payment.installment_total}`;
  if (payment.type === 'goods_full') return 'Paiement de la commande';
  return 'Solde final';
}

/** The lines of the service: offer items, plus the commission when it sits on top. */
function serviceRows(offer) {
  const rows = parseOfferItems(offer?.items).map((item) => {
    const quantity = item?.item_type === 'good' ? Math.max(1, Number(item.quantity) || 1) : 1;
    const amount = lineAmount(item);
    return { label: String(item.label || 'Prestation'), quantity, unit: amount / quantity, amount };
  });
  if (rows.length === 0) return rows;
  const commission = Number(offer.total_amount || 0) - rows.reduce((sum, row) => sum + row.amount, 0);
  if (offer.commission_mode === 'on_top' && commission > 0.005) {
    rows.push({ label: 'Commission plateforme', quantity: 1, unit: commission, amount: commission });
  }
  return rows;
}

/** Text in one call: size, weight, colour, alignment. */
function write(doc, text, x, y, { size = 9.5, bold = false, color = INK, align = 'left' } = {}) {
  doc.setFontSize(size);
  doc.setFont('helvetica', bold ? 'bold' : 'normal');
  doc.setTextColor(...color);
  doc.text(text, x, y, { align });
}

function rule(doc, y, color = LINE, width = 0.2, from = PAGE.margin) {
  doc.setDrawColor(...color);
  doc.setLineWidth(width);
  doc.line(from, y, RIGHT, y);
}

function drawHeader(doc, payment, request, invoiceNumber) {
  const logo = loadBrandLogoDataUrl();
  if (logo) {
    // The file is a 2000x2000 square; the laurel fills only the band from 42 % to 58 %.
    const size = 46;
    doc.addImage(logo, 'PNG', PAGE.margin - 0.7, 14 - size * 0.42, size, size);
  }
  write(doc, 'BY EXCELLENCE', PAGE.margin, 28, { size: 15, bold: true, color: NAVY });
  write(doc, 'AFRICAN SERVICES', PAGE.margin, 33, { size: 8, color: NAVY });
  const lines = [SELLER.name, ...SELLER.address, `TVA ${SELLER.vat}`, `${SELLER.email} · ${SELLER.site}`];
  lines.forEach((line, i) => write(doc, line, PAGE.margin, 40 + i * 4.3, { size: 8.5, color: GREY }));

  write(doc, 'FACTURE', RIGHT, 22, { size: 24, bold: true, color: NAVY, align: 'right' });
  const meta = [
    ['N° de facture', invoiceNumber],
    ['Date', day(payment.paid_date)],
    ['Demande', `#${request.id}`],
    ['Paiement', METHODS[payment.payment_method] || 'Carte'],
  ];
  meta.forEach(([label, value], i) => {
    write(doc, label, RIGHT - 34, 31 + i * 5, { color: GREY, align: 'right' });
    write(doc, String(value), RIGHT, 31 + i * 5, { bold: true, align: 'right' });
  });
  if (isTestPayment(payment)) {
    // A test invoice must never pass for a real one.
    doc.setDrawColor(190, 30, 30);
    doc.setLineWidth(0.6);
    doc.rect(RIGHT - 52, 52, 52, 9);
    write(doc, 'TEST - SANS VALEUR', RIGHT - 26, 58, { size: 11, bold: true, color: [190, 30, 30], align: 'center' });
  }
  rule(doc, 66, NAVY, 0.7);
  return 75;
}

/** A titled address block; returns the y under it. */
function drawParty(doc, title, lines, x, y) {
  write(doc, title, x, y, { size: 8, bold: true, color: GREY });
  let next = y + 6;
  lines.forEach((line, i) => {
    const wrapped = doc.splitTextToSize(line, 80);
    write(doc, wrapped, x, next, { size: i === 0 ? 11 : 9.5, bold: i === 0 });
    next += wrapped.length * 4.8;
  });
  return next;
}

function drawTableHead(doc, y) {
  doc.setFillColor(242, 242, 246);
  doc.rect(PAGE.margin, y, RIGHT - PAGE.margin, 9, 'F');
  const head = { size: 8, bold: true, color: GREY };
  write(doc, 'DESCRIPTION', PAGE.margin + 3, y + 6, head);
  write(doc, 'QTÉ', 128, y + 6, { ...head, align: 'right' });
  write(doc, 'PRIX UNITAIRE', 160, y + 6, { ...head, align: 'right' });
  write(doc, 'MONTANT', RIGHT - 3, y + 6, { ...head, align: 'right' });
  return y + 15;
}

/** Starts a new page when `height` no longer fits on this one. */
function room(doc, y, height, redraw) {
  if (y + height <= PAGE.bottom) return y;
  doc.addPage();
  return redraw ? redraw(doc, 20) : 24;
}

/**
 * @returns {Promise<string>} data URL (application/pdf)
 */
async function buildInvoiceDataUrl(payment, request, offer, extras = {}) {
  const { client = null, clientUser = null, provider = null } = extras;
  const doc = new jsPDF({ unit: 'mm', format: 'a4', compress: true });
  const invoiceNumber = invoiceNumberForPayment(payment);
  const paid = Number(payment.amount);
  const isCompany = Boolean(client?.company_name || client?.vat_number);

  let y = drawHeader(doc, payment, request, invoiceNumber);

  const billed = billingLines(request, client, clientUser);
  const providerLines = [
    request.provider_name || provider?.display_name || '-',
    provider?.vat_number ? `TVA : ${String(provider.vat_number).trim()}` : '',
    provider?.siret ? `BCE : ${String(provider.siret).trim()}` : '',
  ].filter(Boolean);
  const left = drawParty(doc, 'FACTURÉ À', billed.length ? billed : ['-'], PAGE.margin, y);
  const right = drawParty(doc, 'PRESTATION RÉALISÉE PAR', providerLines, 118, y);
  y = Math.max(left, right) + 8;

  const subject = doc.splitTextToSize(String(request.service_description || 'Prestation'), RIGHT - PAGE.margin - 20);
  write(doc, 'Objet', PAGE.margin, y, { bold: true });
  write(doc, subject, PAGE.margin + 20, y);
  y += subject.length * 4.8 + 2;
  if (request.confirmed_date) {
    write(doc, 'Date', PAGE.margin, y, { bold: true });
    write(doc, day(request.confirmed_date), PAGE.margin + 20, y);
    y += 6;
  }
  y = drawTableHead(doc, y + 3);

  const rows = serviceRows(offer);
  const lines = rows.length ? rows : [{ label: paymentLabel(payment), quantity: 1, unit: paid, amount: paid }];
  for (const row of lines) {
    const label = doc.splitTextToSize(row.label, 95);
    y = room(doc, y, label.length * 4.8 + 4, drawTableHead);
    write(doc, label, PAGE.margin + 3, y);
    write(doc, String(row.quantity), 128, y, { align: 'right' });
    write(doc, money(row.unit), 160, y, { align: 'right' });
    write(doc, money(row.amount), RIGHT - 3, y, { align: 'right' });
    y += label.length * 4.8;
    rule(doc, y - 1);
    y += 5;
  }

  // The totals stay together on one page.
  y = room(doc, y, 62);
  const total = (label, value, { bold = false, color = INK } = {}) => {
    write(doc, label, 122, y, { bold, color: bold ? color : GREY });
    write(doc, money(value), RIGHT - 3, y, { bold, color, align: 'right' });
    y += 6;
  };
  y += 2;
  if (rows.length) total('Total de la prestation', offer.total_amount);
  total(`Cette facture : ${paymentLabel(payment)}`, paid);
  if (isCompany) {
    const ht = Math.round((paid / (1 + VAT_RATE_PERCENT / 100)) * 100) / 100;
    total('Total HT', ht);
    total(`TVA ${VAT_RATE_PERCENT} %`, paid - ht);
  }
  rule(doc, y - 2, NAVY, 0.7, 118);
  y += 5;
  write(doc, isCompany ? 'Total TTC payé' : 'Total payé (TVA comprise)', 122, y, { size: 11, bold: true, color: NAVY });
  write(doc, money(paid), RIGHT - 3, y, { size: 13, bold: true, color: NAVY, align: 'right' });
  y += 14;
  doc.setDrawColor(20, 130, 60);
  doc.setLineWidth(0.6);
  doc.rect(PAGE.margin, y - 7, 62, 11);
  write(doc, `PAYÉ le ${day(payment.paid_date)}`, PAGE.margin + 31, y, { size: 11, bold: true, color: [20, 130, 60], align: 'center' });

  const pages = doc.getNumberOfPages();
  for (let page = 1; page <= pages; page += 1) {
    doc.setPage(page);
    rule(doc, 278);
    write(doc, `${SELLER.name} · ${SELLER.address.join(', ')} · TVA ${SELLER.vat}`, PAGE.width / 2, 283, { size: 8, color: GREY, align: 'center' });
    write(doc, `Facture ${invoiceNumber} · Page ${page}/${pages}`, PAGE.width / 2, 288, { size: 8, color: GREY, align: 'center' });
  }

  return doc.output('datauristring');
}

function invoiceNumberForPayment(payment) {
  return `FAC-${String(payment.id).slice(-8).toUpperCase()}`;
}

/**
 * The client of a request. client_id normally holds a user id; old rows hold a
 * clients.id. The request's e-mail settles which one a given number means.
 */
async function requestClient(request, Client, User) {
  if (!request.client_id) return { client: null, clientUser: null };
  const email = (value) => String(value || '').trim().toLowerCase();
  const found = [];
  for (const find of [Client.findByUserId, Client.findById]) {
    const client = await find(request.client_id);
    if (!client) continue;
    const match = { client, clientUser: client.user_id ? await User.findById(client.user_id) : null };
    if (email(match.clientUser?.email) === email(request.client_email)) return match;
    found.push(match);
  }
  return found[0] || { client: null, clientUser: null };
}

async function loadInvoiceContext(paymentId) {
  const payment = await Payment.findById(paymentId);
  if (!payment) return { ok: false, code: 404, error: 'Payment not found' };

  const request = await ServiceRequest.findById(payment.request_id);
  if (!request) return { ok: false, code: 404, error: 'Request not found' };

  const Client = require('../models/Client');
  const User = require('../models/User');
  const Provider = require('../models/Provider');

  const { client, clientUser } = await requestClient(request, Client, User);
  const offer = payment.offer_id ? await Offer.findById(payment.offer_id) : null;
  const providerId = payment.provider_id || offer?.provider_id || request.provider_id;
  const provider = providerId ? await Provider.findById(providerId) : null;

  return { ok: true, payment, request, client, clientUser, offer, provider };
}

/**
 * Build PDF, persist invoice_url when missing, return buffer for email/download.
 */
async function ensurePaymentInvoiceStored(paymentId) {
  const ctx = await loadInvoiceContext(paymentId);
  if (!ctx.ok) return ctx;

  const { payment, request, client, clientUser, offer, provider } = ctx;
  const dataUrl = await buildInvoiceDataUrl(payment, request, offer, {
    client,
    clientUser,
    provider,
  });
  const base64 = dataUrl.replace(/^data:application\/pdf;base64,/, '');
  const buffer = Buffer.from(base64, 'base64');
  const invoiceNumber = invoiceNumberForPayment(payment);
  const filename = `facture-${invoiceNumber}.pdf`;

  let publicUrl = payment.invoice_url || null;
  if (!publicUrl) {
    const { uploadBuffer } = require('./objectStorage');
    const constants = require('../../constants/constant');
    const uploaded = await uploadBuffer(
      { buffer, mime: 'application/pdf', ext: '.pdf', entity: 'invoice' },
      constants
    );
    publicUrl = uploaded.publicUrl;
    await Payment.update(payment.id, { invoice_url: publicUrl });
    await reopenIfMoneyHeld(payment.request_id).catch((e) => {
      console.warn('[invoice] request status check failed:', e.message);
    });
  }

  return {
    ok: true,
    buffer,
    filename,
    invoiceNumber,
    publicUrl,
    payment,
    request,
  };
}

/**
 * @param {number|string} paymentId
 * @param {{ user: { id: number, email: string, role?: string }}} ctx
 */
async function generateInvoicePdfForPayment(paymentId, ctx) {
  const loaded = await loadInvoiceContext(paymentId);
  if (!loaded.ok) return loaded;

  const { payment, request, client, clientUser, offer, provider } = loaded;
  const isAdmin = ctx.user?.role === 'admin';
  const isOwner = client && Number(client.user_id) === Number(ctx.user?.id);
  const isProvider =
    ctx.user?.role === 'provider' &&
    provider &&
    Number(provider.user_id) === Number(ctx.user?.id);
  if (!isAdmin && !isOwner && !isProvider) {
    return { ok: false, code: 403, error: 'Forbidden' };
  }

  // The PDF itself, never a link: the stored copy is not reachable from the web,
  // and an invoice holds personal data.
  const dataUrl = await buildInvoiceDataUrl(payment, request, offer, { client, clientUser, provider });
  return { ok: true, url: dataUrl, success: true, invoiceNumber: invoiceNumberForPayment(payment) };
}

module.exports = {
  generateInvoicePdfForPayment,
  buildInvoiceDataUrl,
  billingLines,
  ensurePaymentInvoiceStored,
  invoiceNumberForPayment,
};
