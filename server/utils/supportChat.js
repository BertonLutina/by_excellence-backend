const crypto = require('crypto');
const { toE164 } = require('../notifications/phone');

const SOURCE_PAGES = new Set(['home', 'provider_home']);
const TOKEN_RE = /^[a-f0-9]{64}$/;
const MAX_BODY = 2000;
const MAX_NAME = 80;

function cleanText(value, max) {
  return String(value || '')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '')
    .trim()
    .slice(0, max);
}

function newVisitorToken() {
  return crypto.randomBytes(32).toString('hex');
}

function parseVisitorToken(value) {
  const token = String(value || '').trim().toLowerCase();
  return TOKEN_RE.test(token) ? token : null;
}

function parseSourcePage(value) {
  const page = String(value || '').trim();
  return SOURCE_PAGES.has(page) ? page : null;
}

function parseMessageBody(value) {
  const body = cleanText(value, MAX_BODY);
  return body.length ? body : null;
}

function parseVisitorName(value) {
  const name = cleanText(value, MAX_NAME);
  return name.length ? name : null;
}

/** Empty stays empty. A non-empty value must become E.164 or it is rejected. */
function parseVisitorPhone(value, defaultDialCode = '') {
  const raw = String(value || '').trim();
  if (!raw) return { phone: null };
  const phone = toE164(raw, defaultDialCode);
  if (!phone) return { error: 'invalid_phone' };
  return { phone };
}

module.exports = {
  SOURCE_PAGES,
  newVisitorToken,
  parseVisitorToken,
  parseSourcePage,
  parseMessageBody,
  parseVisitorName,
  parseVisitorPhone,
};
