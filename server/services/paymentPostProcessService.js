const { paidAsProduction } = require('../utils/paymentTestMode');
const Payment = require('../models/Payment');
const ServiceRequest = require('../models/ServiceRequest');
const Offer = require('../models/Offer');
const paymentCommissionService = require('./paymentCommissionService');
const { holdPatch } = require('../utils/escrowHold');
const { computeFinalPaymentDueDate } = require('../utils/paymentWindow');
const { ensurePaymentInvoiceStored } = require('./invoicePdfService');
const { notifyRequestStatusChange, notifyInstallmentPaid } = require('./notificationService');

function mysqlDateTime(iso) {
  if (!iso) return new Date().toISOString().slice(0, 19).replace('T', ' ');
  const s = String(iso);
  return s.includes('T') ? s.slice(0, 19).replace('T', ' ') : s;
}

async function updateServiceRequestStatusAfterPayment(payment, request, { fromWebhook }) {
  if (!request) return;
  const rid = request.id;
  const oldStatus = request.status;
  let newStatus = oldStatus;
  // Paid in full but the money is still held: the service is yet to be confirmed.
  // (A database trigger writes "completed" on the same payment; this replaces it.)
  const held = payment.escrow_status === 'held';
  const paidStatus = held ? 'date_confirmed' : 'completed';

  if (payment.type === 'deposit') {
    newStatus = 'deposit_paid';
    await ServiceRequest.update(rid, { status: newStatus });
  } else if (payment.type === 'final' || payment.type === 'goods_full') {
    newStatus = paidStatus;
    await ServiceRequest.update(rid, { status: newStatus });
  } else if (payment.type === 'installment') {
    if (fromWebhook) {
      const idx = Number(payment.installment_index);
      const total = Number(payment.installment_total);
      if (idx === total && total > 0) {
        newStatus = paidStatus;
        await ServiceRequest.update(rid, { status: newStatus });
      }
    } else {
      const all = await Payment.findAll({ filters: { request_id: rid }, limit: 200 });
      const installments = all.filter((p) => p.type === 'installment');
      const allPaid = installments.every(
        (p) => Number(p.id) === Number(payment.id) || p.status === 'paid'
      );
      if (allPaid) {
        newStatus = paidStatus;
        await ServiceRequest.update(rid, { status: newStatus });
      } else if (
        !['deposit_paid', 'date_confirmed', 'final_payment_pending'].includes(request.status)
      ) {
        newStatus = 'deposit_paid';
        await ServiceRequest.update(rid, { status: newStatus });
      }
    }
  }

  // "Date confirmed" says nothing about the money: announce the payment instead.
  const paymentOnly = held && newStatus === 'date_confirmed' && payment.type !== 'deposit';
  if (newStatus !== oldStatus && !paymentOnly) {
    notifyRequestStatusChange(rid, newStatus).catch((e) => {
      console.warn('[paymentPostProcess] status notify failed:', e.message);
    });
  } else if (payment.type === 'installment' || paymentOnly) {
    notifyInstallmentPaid(payment).catch((e) => {
      console.warn('[paymentPostProcess] installment notify failed:', e.message);
    });
  }
}

async function ensureFinalPaymentAfterDeposit(payment) {
  if (!payment.offer_id) return;

  const offer = await Offer.findById(payment.offer_id);
  if (!offer) return;

  /** Admin approved paiement en N fois : les tranches couvrent le solde, pas de ligne "final". */
  if (offer.installment_status === 'approved') return;

  const installmentRows = await Payment.findAll({
    filters: { offer_id: payment.offer_id, type: 'installment' },
    limit: 50,
  });
  if (installmentRows.length > 0) return;

  const existing = await Payment.findAll({
    filters: { request_id: payment.request_id, type: 'final' },
    limit: 20,
  });
  if (existing.length > 0) return;

  const finalAmount = Number(offer.total_amount || 0) - Number(offer.deposit_amount || 0);
  if (!(finalAmount > 0)) return;

  const request = await ServiceRequest.findById(payment.request_id);
  const eventDate = request ? (request.confirmed_date || request.preferred_date) : null;
  const due_date = eventDate
    ? computeFinalPaymentDueDate(new Date(eventDate)).toISOString().slice(0, 19).replace('T', ' ')
    : null;

  await Payment.create({
    request_id: payment.request_id,
    offer_id: payment.offer_id,
    type: 'final',
    amount: finalAmount,
    status: 'pending',
    due_date,
  });
}

/**
 * Mark a pending payment as paid, apply commission snapshot, update request, create final after deposit.
 * @param {number|string} paymentId
 * @param {{ payment_method?: string, fromWebhook?: boolean }} options
 */
async function markPaymentPaid(paymentId, options = {}) {
  const payment = await Payment.findById(paymentId);
  if (!payment) return { ok: false, code: 404, error: 'Payment not found' };
  if (payment.status !== 'pending') {
    return { ok: false, code: 400, error: 'Payment already processed' };
  }

  const commission = await paymentCommissionService.commissionFieldsForPaidTransition(payment);
  const paidDate = mysqlDateTime(new Date().toISOString());

  const paidPatch = {
    status: 'paid',
    paid_date: paidDate,
    payment_method: options.payment_method || 'card',
    commission_rate_percent: commission.commission_rate_percent,
    admin_commission_amount: commission.admin_commission_amount,
    provider_net_amount: commission.provider_net_amount,
  };
  if (paidPatch.payment_method === 'cash' || !options.fromWebhook) paidPatch.stripe_fee_amount = 0;
  paidPatch.production = paidAsProduction(options);
  // Read before the update: database triggers move the request status during it,
  // and the change would then go unnoticed (no notification, no status e-mail).
  const request = await ServiceRequest.findById(payment.request_id);
  Object.assign(paidPatch, holdPatch(request));
  await Payment.update(paymentId, paidPatch);

  const fresh = await Payment.findById(paymentId);

  await updateServiceRequestStatusAfterPayment(fresh, request, {
    fromWebhook: Boolean(options.fromWebhook),
  });

  if (fresh.type === 'deposit') {
    await ensureFinalPaymentAfterDeposit(fresh);
  }

  // Persist invoice PDF for later download / email attachment (non-blocking).
  ensurePaymentInvoiceStored(paymentId).catch((e) => {
    console.warn('[invoice] auto-save failed:', e.message);
  });

  return { ok: true, payment: fresh, request };
}

module.exports = {
  markPaymentPaid,
  updateServiceRequestStatusAfterPayment,
  ensureFinalPaymentAfterDeposit,
};
