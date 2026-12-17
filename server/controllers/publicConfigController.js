/**
 * Public, non-sensitive platform configuration.
 * Exposes commission rates so the frontend never hardcodes them
 * (single source of truth: env vars read by server/utils/commission.js).
 */
const { standardPercent, premiumDefaultPercent } = require('../utils/commission');
const {
  PARTNERSHIP_SPLIT_PAYOUTS_ENABLED,
  WHATSAPP_BUSINESS_NUMBER,
  META_WABA_TOKEN,
  META_WABA_PHONE_ID,
  META_WEBHOOK_VERIFY_TOKEN,
  META_APP_SECRET,
} = require('../../constants/constant');
const { describeWhatsapp } = require('../utils/whatsappSetup');

const { PAYMENT_PRODUCTION } = require('../../constants/paymentMode');

function getPublicConfig(req, res) {
  res.json({
    payments: {
      production: PAYMENT_PRODUCTION,
    },
    commission: {
      standard_percent: standardPercent(),
      premium_default_percent: premiumDefaultPercent(),
    },
    partnerships: {
      split_payouts_enabled: Boolean(PARTNERSHIP_SPLIT_PAYOUTS_ENABLED),
    },
    support_chat: { enabled: true },
    whatsapp: describeWhatsapp({
      number: WHATSAPP_BUSINESS_NUMBER,
      token: META_WABA_TOKEN,
      phoneId: META_WABA_PHONE_ID,
      verifyToken: META_WEBHOOK_VERIFY_TOKEN,
      appSecret: META_APP_SECRET,
    }),
  });
}

module.exports = { getPublicConfig };
