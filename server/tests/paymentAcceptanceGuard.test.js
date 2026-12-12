const test = require('node:test');
const assert = require('node:assert/strict');

const Payment = require('../models/Payment');
const Offer = require('../models/Offer');
const { assertPaymentOrderForCheckout } = require('../services/stripePaymentGuards');

const originals = { findAll: Payment.findAll, findById: Offer.findById };
test.afterEach(() => {
  Payment.findAll = originals.findAll;
  Offer.findById = originals.findById;
});

const paidDeposit = () => {
  Payment.findAll = async () => [{ type: 'deposit', status: 'paid' }];
};
const offerWith = (status) => {
  Offer.findById = async () => ({ id: 5, status });
};
const payment = (type, extra = {}) => ({ id: 8, request_id: 5, offer_id: 5, type, ...extra });

for (const type of ['deposit', 'installment', 'final', 'goods_full']) {
  test(`${type}: refused while the client has not accepted the offer`, async () => {
    paidDeposit();
    offerWith('sent_to_client');
    const error = await assertPaymentOrderForCheckout(payment(type, { installment_index: 1 }));
    assert.match(String(error), /accept/i);
  });
}

test('a rejected or missing offer cannot be paid', async () => {
  offerWith('rejected');
  assert.match(String(await assertPaymentOrderForCheckout(payment('deposit'))), /accept/i);
  Offer.findById = async () => null;
  assert.match(String(await assertPaymentOrderForCheckout(payment('deposit'))), /accept/i);
});

test('an accepted offer keeps the usual order rules', async () => {
  offerWith('accepted');
  Payment.findAll = async () => [];
  assert.equal(await assertPaymentOrderForCheckout(payment('deposit')), null);
  assert.match(await assertPaymentOrderForCheckout(payment('installment', { installment_index: 1 })), /acompte/i);
  paidDeposit();
  assert.equal(await assertPaymentOrderForCheckout(payment('final')), null);
});
