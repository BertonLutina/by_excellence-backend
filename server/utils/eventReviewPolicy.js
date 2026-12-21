'use strict';

/**
 * Règles des avis d'invités (QR) : quand ils sont possibles, et qui peut noter.
 * Pur et testable ; le contrôleur applique le verdict.
 */

const { dayOf } = require('./paymentWindow');

/** Jours après l'événement pendant lesquels le QR accepte encore un avis. */
const REVIEW_DAYS_AFTER = 14;
/** Plafond d'avis d'invités par mission : bloque l'inondation par des comptes jetables. */
const MAX_GUEST_REVIEWS_PER_MISSION = 40;

const brusselsToday = (now) => dayOf(new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Brussels' }).format(now));

/**
 * 'too_early' avant le jour de l'événement, 'expired' après la fenêtre, sinon 'open'.
 * Sans date d'événement connue, la fenêtre reste ouverte.
 */
function reviewWindow(eventDate, now = new Date()) {
  const event = eventDate ? dayOf(eventDate) : null;
  if (event == null) return { state: 'open', opensOn: null };
  const today = brusselsToday(now);
  if (today < event) return { state: 'too_early', opensOn: new Date(event).toISOString().slice(0, 10) };
  if (today > event + REVIEW_DAYS_AFTER * 86400000) return { state: 'expired', opensOn: null };
  return { state: 'open', opensOn: null };
}

module.exports = { reviewWindow, REVIEW_DAYS_AFTER, MAX_GUEST_REVIEWS_PER_MISSION };
