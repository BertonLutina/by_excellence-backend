const { isTestPayment } = require('../utils/paymentTestMode');
const { reopenIfMoneyHeld } = require('./requestCompletionService');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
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

function crc32(buf) {
  let c = ~0;
  for (let i = 0; i < buf.length; i += 1) {
    c ^= buf[i];
    for (let k = 0; k < 8; k += 1) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return (~c) >>> 0;
}

function pngChunk(type, data) {
  const body = Buffer.concat([Buffer.from(type), data]);
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  body.copy(out, 4);
  out.writeUInt32BE(crc32(body), 8 + data.length);
  return out;
}

/** Decode an 8-bit RGB, RGBA or indexed PNG into {w,h,pix(x,y)->[r,g,b,a]}. */
function decodePng(buf) {
  if (buf.toString('ascii', 1, 4) !== 'PNG') return null;
  let pos = 8;
  let w = 0;
  let h = 0;
  let color = 0;
  let bit = 0;
  let idat = Buffer.alloc(0);
  let plte = null;
  let trns = null;
  while (pos + 8 <= buf.length) {
    const length = buf.readUInt32BE(pos);
    const type = buf.toString('ascii', pos + 4, pos + 8);
    const chunk = buf.subarray(pos + 8, pos + 8 + length);
    if (type === 'IHDR') {
      w = chunk.readUInt32BE(0);
      h = chunk.readUInt32BE(4);
      bit = chunk[8];
      color = chunk[9];
    } else if (type === 'PLTE') plte = chunk;
    else if (type === 'tRNS') trns = chunk;
    else if (type === 'IDAT') idat = Buffer.concat([idat, chunk]);
    else if (type === 'IEND') break;
    pos += 12 + length;
  }
  if (bit !== 8 || ![2, 3, 6].includes(color)) return null;
  const bpp = color === 3 ? 1 : (color === 6 ? 4 : 3);
  const raw = zlib.inflateSync(idat);
  const stride = w * bpp;
  const rows = [];
  let i = 0;
  let prev = Buffer.alloc(stride);
  const paeth = (a, b, c) => {
    const p = a + b - c;
    const pa = Math.abs(p - a);
    const pb = Math.abs(p - b);
    const pc = Math.abs(p - c);
    if (pa <= pb && pa <= pc) return a;
    return pb <= pc ? b : c;
  };
  for (let y = 0; y < h; y += 1) {
    const filter = raw[i];
    i += 1;
    const row = Buffer.from(raw.subarray(i, i + stride));
    i += stride;
    for (let x = 0; x < stride; x += 1) {
      const left = x >= bpp ? row[x - bpp] : 0;
      const up = prev[x];
      const ul = x >= bpp ? prev[x - bpp] : 0;
      if (filter === 1) row[x] = (row[x] + left) & 255;
      else if (filter === 2) row[x] = (row[x] + up) & 255;
      else if (filter === 3) row[x] = (row[x] + Math.floor((left + up) / 2)) & 255;
      else if (filter === 4) row[x] = (row[x] + paeth(left, up, ul)) & 255;
    }
    prev = row;
    rows.push(row);
  }
  const pix = (x, y) => {
    const o = x * bpp;
    const row = rows[y];
    if (color === 3) {
      const idx = row[o];
      const a = trns && idx < trns.length ? trns[idx] : 255;
      return [plte[idx * 3], plte[idx * 3 + 1], plte[idx * 3 + 2], a];
    }
    if (color === 6) return [row[o], row[o + 1], row[o + 2], row[o + 3]];
    return [row[o], row[o + 1], row[o + 2], 255];
  };
  return { w, h, pix };
}

function encodeRgbaPng(w, h, rgba) {
  const stride = w * 4;
  const raw = Buffer.alloc((stride + 1) * h);
  for (let y = 0; y < h; y += 1) {
    const start = y * (stride + 1);
    raw[start] = 0;
    rgba.copy(raw, start + 1, y * stride, (y + 1) * stride);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', zlib.deflateSync(raw)),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

/** The official lockup: laurel, then the two centred lines. Trim the empty margin. */
function cropLockup(buf) {
  const png = decodePng(buf);
  if (!png) return buf;
  let minX = png.w;
  let minY = png.h;
  let maxX = 0;
  let maxY = 0;
  const step = 2;
  for (let y = 0; y < png.h; y += step) {
    for (let x = 0; x < png.w; x += step) {
      if (png.pix(x, y)[3] > 16) {
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX <= minX || maxY <= minY) return buf;
  const pad = 8;
  const x0 = Math.max(0, minX - pad);
  const y0 = Math.max(0, minY - pad);
  const x1 = Math.min(png.w - 1, maxX + pad);
  const y1 = Math.min(png.h - 1, maxY + pad);
  const w = x1 - x0 + 1;
  const h = y1 - y0 + 1;
  const rgba = Buffer.alloc(w * h * 4);
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      const [r, g, b, a] = png.pix(x0 + x, y0 + y);
      const o = (y * w + x) * 4;
      rgba[o] = r;
      rgba[o + 1] = g;
      rgba[o + 2] = b;
      rgba[o + 3] = a;
    }
  }
  return encodeRgbaPng(w, h, rgba);
}

let lockupDataUrl = null;

function loadBrandLogoDataUrl() {
  if (lockupDataUrl) return lockupDataUrl;
  const candidates = [
    path.join(__dirname, '../../../by-excellence/assets/logo.png'),
    path.join(__dirname, '../../../by-excellence/public/logo.png'),
  ];
  for (const file of candidates) {
    try {
      if (!fs.existsSync(file)) continue;
      const cropped = cropLockup(fs.readFileSync(file));
      lockupDataUrl = `data:image/png;base64,${cropped.toString('base64')}`;
      return lockupDataUrl;
    } catch {
      /* try next */
    }
  }
  return null;
}

/** Who performed the service: the company, not the person's name. */
function performerLines(request, provider) {
  const clean = (value) => String(value || '').trim();
  const company = clean(provider?.company_name);
  return [
    company || clean(request.provider_name || provider?.display_name) || '-',
    provider?.vat_number ? `TVA : ${clean(provider.vat_number)}` : '',
    provider?.siret ? `BCE : ${clean(provider.siret)}` : '',
  ].filter(Boolean);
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
  // Official lockup: laurel, then the two lines centred underneath, in the logo's own type.
  const logoW = 62;
  const logoH = logoW * (602 / 1722);
  if (logo) doc.addImage(logo, 'PNG', PAGE.margin, 10, logoW, logoH);
  const lines = [SELLER.name, ...SELLER.address, `TVA ${SELLER.vat}`, `${SELLER.email} · ${SELLER.site}`];
  const addressTop = 10 + logoH + 4;
  lines.forEach((line, i) => write(doc, line, PAGE.margin, addressTop + i * 4.3, { size: 8.5, color: GREY }));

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
  const providerLines = performerLines(request, provider);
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
  // Labels share a left edge. A long one slides left so it never runs into the amount.
  const amountRight = RIGHT - 3;
  const labelXFor = (label, amount, size, amountSize, bold) => {
    doc.setFont('helvetica', bold ? 'bold' : 'normal');
    doc.setFontSize(size);
    const labelW = doc.getTextWidth(label);
    doc.setFontSize(amountSize);
    const amountLeft = amountRight - doc.getTextWidth(amount);
    return 122 + labelW + 6 > amountLeft ? Math.max(PAGE.margin, amountLeft - 6 - labelW) : 122;
  };
  const total = (label, value, { bold = false, color = INK, size = 9.5 } = {}) => {
    const amount = money(value);
    write(doc, label, labelXFor(label, amount, size, size, bold), y, { size, bold, color: bold ? color : GREY });
    write(doc, amount, amountRight, y, { size, bold, color, align: 'right' });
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
  const totalLabel = isCompany ? 'Total TTC payé' : 'Total payé (TVA comprise)';
  const totalAmount = money(paid);
  const labelX = labelXFor(totalLabel, totalAmount, 11, 13, true);
  rule(doc, y - 2, NAVY, 0.7, Math.min(118, labelX));
  y += 5;
  write(doc, totalLabel, labelX, y, { size: 11, bold: true, color: NAVY });
  write(doc, totalAmount, amountRight, y, { size: 13, bold: true, color: NAVY, align: 'right' });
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
