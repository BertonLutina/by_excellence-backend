const {
  META_WEBHOOK_VERIFY_TOKEN,
  META_APP_SECRET,
  META_WABA_TOKEN,
  META_WABA_PHONE_ID,
} = require('../../constants/constant');
const { verifyMetaSignature } = require('../utils/whatsappSetup');
const { parseMessageBody, parseVisitorName } = require('../utils/supportChat');
const { recordWhatsappInbound } = require('../services/supportChatService');

function apiReady() {
  return Boolean(META_WABA_TOKEN && META_WABA_PHONE_ID && META_WEBHOOK_VERIFY_TOKEN && META_APP_SECRET);
}

function verify(req, res) {
  if (!META_WEBHOOK_VERIFY_TOKEN) {
    return res.status(503).json({ error: 'WhatsApp webhook is not configured' });
  }
  const mode = req.query['hub.mode'];
  const token = req.query['hub.verify_token'];
  const challenge = req.query['hub.challenge'];
  if (mode === 'subscribe' && token === META_WEBHOOK_VERIFY_TOKEN && challenge) {
    return res.status(200).send(String(challenge));
  }
  return res.status(403).json({ error: 'Forbidden' });
}

async function receive(req, res) {
  if (!apiReady()) {
    return res.status(200).json({ received: false, reason: 'not_configured' });
  }
  const raw = req.rawBody || Buffer.from(JSON.stringify(req.body || {}));
  if (!verifyMetaSignature(raw, req.get('x-hub-signature-256'), META_APP_SECRET)) {
    return res.status(403).json({ error: 'Invalid signature' });
  }
  try {
    const entries = Array.isArray(req.body?.entry) ? req.body.entry : [];
    for (const entry of entries) {
      const changes = Array.isArray(entry?.changes) ? entry.changes : [];
      for (const change of changes) {
        const value = change?.value || {};
        const name = parseVisitorName(value.contacts?.[0]?.profile?.name);
        const messages = Array.isArray(value.messages) ? value.messages : [];
        for (const message of messages) {
          if (message?.type !== 'text') continue;
          const body = parseMessageBody(message.text?.body);
          const waId = String(message.from || '').replace(/[^\d]/g, '');
          if (!body || !waId) continue;
          await recordWhatsappInbound({
            waId,
            name,
            body,
            externalId: message.id ? String(message.id).slice(0, 128) : null,
          });
        }
      }
    }
    return res.status(200).json({ received: true });
  } catch (err) {
    console.error('[whatsapp] inbound failed:', err.message);
    return res.status(500).json({ error: 'Inbound failed' });
  }
}

module.exports = { verify, receive };
