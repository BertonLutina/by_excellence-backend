const crypto = require('crypto');

/**
 * Public WhatsApp status. Never includes tokens or secrets.
 * `api_ready` is true only when Meta can both send and verify the webhook.
 */
function describeWhatsapp({ number, token, phoneId, verifyToken, appSecret } = {}) {
  const digits = String(number || '').replace(/[^\d]/g, '');
  const valid = digits.length >= 8 && digits.length <= 15;
  return {
    number: valid ? `+${digits}` : null,
    link: valid ? `https://wa.me/${digits}` : null,
    api_ready: Boolean(token && phoneId && verifyToken && appSecret),
  };
}

function verifyMetaSignature(rawBody, header, appSecret) {
  if (!appSecret) return false;
  const given = String(header || '');
  const expected = `sha256=${crypto.createHmac('sha256', appSecret).update(rawBody || Buffer.alloc(0)).digest('hex')}`;
  const a = Buffer.from(expected);
  const b = Buffer.from(given);
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

module.exports = { describeWhatsapp, verifyMetaSignature };
