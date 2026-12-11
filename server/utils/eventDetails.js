/**
 * Event details attached to a service request (type, guests, location).
 * Pure helper: never trust the browser, normalise and bound every value.
 */
const EVENT_TYPES = Object.freeze([
  'wedding',
  'birthday',
  'baptism',
  'dowry',
  'funeral',
  'corporate',
  'conference',
  'party',
  'other',
]);

const MAX_GUESTS = 100000;
const MAX_LOCATION_LEN = 255;

function normalizeEventDetails(body = {}) {
  const rawType = String(body?.event_type ?? '').trim().toLowerCase();
  const event_type = EVENT_TYPES.includes(rawType) ? rawType : null;

  const guests = Number.parseInt(body?.guest_count, 10);
  const guest_count = Number.isFinite(guests) && guests > 0 ? Math.min(guests, MAX_GUESTS) : null;

  const location = String(body?.event_location ?? '').replace(/\s+/g, ' ').trim();
  const event_location = location ? location.slice(0, MAX_LOCATION_LEN) : null;

  return { event_type, guest_count, event_location };
}

module.exports = { EVENT_TYPES, normalizeEventDetails };
