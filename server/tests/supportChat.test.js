const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const {
  parseVisitorToken,
  parseSourcePage,
  parseMessageBody,
  parseVisitorPhone,
  newVisitorToken,
} = require('../utils/supportChat');
const { describeWhatsapp, verifyMetaSignature } = require('../utils/whatsappSetup');

test('a visitor token is 64 hex characters, anything else is refused', () => {
  const token = newVisitorToken();
  assert.equal(parseVisitorToken(token), token);
  assert.equal(parseVisitorToken('abc'), null);
  assert.equal(parseVisitorToken(`${token}ff`), null);
});

test('only the home and provider pages can open a support thread', () => {
  assert.equal(parseSourcePage('home'), 'home');
  assert.equal(parseSourcePage('provider_home'), 'provider_home');
  assert.equal(parseSourcePage('admin'), null);
});

test('a message is trimmed and cannot be empty', () => {
  assert.equal(parseMessageBody('  bonjour  '), 'bonjour');
  assert.equal(parseMessageBody('   '), null);
  assert.equal(parseMessageBody('a'.repeat(2001)).length, 2000);
});

test('a phone is stored in E.164 or rejected', () => {
  assert.deepEqual(parseVisitorPhone(''), { phone: null });
  assert.deepEqual(parseVisitorPhone('+32470123456'), { phone: '+32470123456' });
  assert.deepEqual(parseVisitorPhone('0470123456', '32'), { phone: '+32470123456' });
  assert.deepEqual(parseVisitorPhone('pas un numero'), { error: 'invalid_phone' });
});

test('the public WhatsApp status never includes secrets', () => {
  const secret = 'super-secret-token';
  const status = describeWhatsapp({
    number: '+32 470 12 34 56',
    token: secret,
    phoneId: '123',
    verifyToken: 'verify',
    appSecret: 'app',
  });
  assert.equal(status.number, '+32470123456');
  assert.equal(status.link, 'https://wa.me/32470123456');
  assert.equal(status.api_ready, true);
  assert.equal(JSON.stringify(status).includes(secret), false);

  const empty = describeWhatsapp({});
  assert.equal(empty.number, null);
  assert.equal(empty.link, null);
  assert.equal(empty.api_ready, false);
});

test('Meta webhook signatures are checked with the app secret', () => {
  const body = Buffer.from('{"ok":true}');
  const secret = 'app-secret';
  const signature = `sha256=${crypto.createHmac('sha256', secret).update(body).digest('hex')}`;
  assert.equal(verifyMetaSignature(body, signature, secret), true);
  assert.equal(verifyMetaSignature(body, signature, 'other'), false);
  assert.equal(verifyMetaSignature(body, signature, ''), false);
});
