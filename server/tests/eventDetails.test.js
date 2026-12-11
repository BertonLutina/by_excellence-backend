const test = require('node:test');
const assert = require('node:assert/strict');
const { normalizeEventDetails } = require('../utils/eventDetails');

test('normalizeEventDetails keeps valid values', () => {
  assert.deepEqual(
    normalizeEventDetails({ event_type: 'Wedding', guest_count: '120', event_location: '  Salle  Lumière, Bruxelles ' }),
    { event_type: 'wedding', guest_count: 120, event_location: 'Salle Lumière, Bruxelles' }
  );
});

test('normalizeEventDetails rejects unknown type, bad guests and empty location', () => {
  assert.deepEqual(
    normalizeEventDetails({ event_type: "x'; DROP TABLE", guest_count: '-3', event_location: '   ' }),
    { event_type: null, guest_count: null, event_location: null }
  );
  assert.deepEqual(normalizeEventDetails({}), { event_type: null, guest_count: null, event_location: null });
});

test('normalizeEventDetails bounds guest count and location length', () => {
  const out = normalizeEventDetails({ guest_count: 9999999, event_location: 'a'.repeat(400) });
  assert.equal(out.guest_count, 100000);
  assert.equal(out.event_location.length, 255);
});
