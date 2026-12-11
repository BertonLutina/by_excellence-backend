const test = require('node:test');
const assert = require('node:assert/strict');
const {
  buildDescriptionFromSelectedItems,
} = require('../utils/serviceRequestSelectedItems');

test('buildDescriptionFromSelectedItems labels selected goods as biens', () => {
  const description = buildDescriptionFromSelectedItems([
    {
      service_item_id: 42,
      item_type: 'good',
      title: 'Caisse de jus',
      quantity: 3,
      unit_price: 18,
      price_type: 'fixed',
    },
  ]);

  assert.match(description, /\[Bien\] Caisse de jus x3 — 18€/);
  assert.doesNotMatch(description, /\[Service\] Caisse de jus/);
});

test('buildDescriptionFromSelectedItems précise l\'unité de facturation (jour, horaire, forfait)', () => {
  const description = buildDescriptionFromSelectedItems([
    { service_item_id: 1, item_type: 'package', title: 'React native', quantity: 1, unit_price: 75, price_type: 'fixed', unit: 'day' },
    { service_item_id: 2, item_type: 'service', title: 'Coaching', quantity: 1, unit_price: 40, price_type: 'hourly', unit: null },
    { service_item_id: 3, item_type: 'service', title: 'Site vitrine', quantity: 1, unit_price: 900, price_type: 'fixed', unit: null },
  ]);
  assert.match(description, /React native — 75€\/jour/);
  assert.match(description, /Coaching — 40€\/h/);
  assert.match(description, /Site vitrine — 900€ \(ref/);
});
