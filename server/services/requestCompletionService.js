/**
 * A request is "completed" only once it is paid and the money is no longer held:
 * the client confirmed the service, the delay passed, or the admin released it.
 */
const Payment = require('../models/Payment');
const ServiceRequest = require('../models/ServiceRequest');
const { notifyRequestStatusChange } = require('./notificationService');

async function completeIfServiceDone(requestId) {
  const request = await ServiceRequest.findById(requestId);
  if (!request || ['completed', 'cancelled'].includes(request.status)) return false;

  const payments = await Payment.findAll({ filters: { request_id: requestId }, limit: 200 });
  const waiting = payments.some(
    (p) => p.status === 'pending' || ['held', 'disputed', 'refunded'].includes(p.escrow_status),
  );
  if (waiting || !payments.some((p) => p.status === 'paid')) return false;

  await ServiceRequest.update(requestId, { status: 'completed' });
  notifyRequestStatusChange(requestId, 'completed').catch((e) => {
    console.warn('[completion] notify failed:', e.message);
  });
  return true;
}

module.exports = { completeIfServiceDone };
