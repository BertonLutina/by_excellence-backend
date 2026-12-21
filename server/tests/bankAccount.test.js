const test = require('node:test');
const assert = require('node:assert/strict');
const { validateBankAccount, bankAccountRule, IBAN_LENGTHS } = require('../utils/bankAccount');

test('IBAN valides acceptés, normalisés sans espaces', () => {
  for (const [cc, iban] of [
    ['BE', 'be68 5390 0754 7034'],
    ['FR', 'FR14 2004 1010 0505 0001 3M02 606'],
    ['SN', 'SN08 SN01 0015 2000 0485 0000 3035'],
    ['MA', 'MA64 0115 1900 0001 2050 0053 4921'],
  ]) {
    const r = validateBankAccount(cc, iban);
    assert.equal(r.ok, true, `${cc}: ${JSON.stringify(r)}`);
    assert.equal(r.kind, 'iban');
    assert.equal(r.number.includes(' '), false);
  }
});

test('IBAN : mauvais préfixe, mauvaise longueur, mauvaise clé', () => {
  assert.equal(validateBankAccount('BE', 'FR1420041010050500013M02606').code, 'format');
  assert.equal(validateBankAccount('BE', 'BE6853900754703').code, 'length');
  assert.equal(validateBankAccount('BE', 'BE68539007547035').code, 'checksum');
});

test('pays hors IBAN : numéro local, Nigeria = 10 chiffres exactement', () => {
  assert.equal(bankAccountRule('NG').kind, 'local');
  assert.equal(validateBankAccount('NG', '0123456789').ok, true);
  assert.equal(validateBankAccount('NG', '012345678').ok, false);
  assert.equal(validateBankAccount('NG', '01234567AB').ok, false);
  assert.equal(validateBankAccount('GH', '1234567890123').ok, true);
  assert.equal(validateBankAccount('CD', '12').ok, false);
});

test('pays invalide refusé', () => {
  assert.equal(validateBankAccount('BEL', 'x').code, 'country');
  assert.equal(validateBankAccount('', 'BE68539007547034').code, 'country');
});

test('registre : longueurs plausibles', () => {
  for (const [cc, n] of Object.entries(IBAN_LENGTHS)) assert.ok(n >= 15 && n <= 32, cc);
});
