/** Rules for test payments (payments.production = 0). */
const { PAYMENT_PRODUCTION } = require('../../constants/paymentMode');

/** A row without the column is a real payment. */
function isTestPayment(payment) {
  return payment?.production != null && Number(payment.production) === 0;
}

/**
 * Value to store when a payment becomes paid: paid without Stripe is a test,
 * paid through a Stripe webhook is real, anything else follows the mode.
 */
function paidAsProduction({ test, fromWebhook } = {}) {
  if (test) return 0;
  if (fromWebhook) return 1;
  return PAYMENT_PRODUCTION;
}

module.exports = { isTestPayment, paidAsProduction };
