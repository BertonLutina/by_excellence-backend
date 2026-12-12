/**
 * Money a client has paid is held until the service day has passed: it is what
 * makes a dispute possible and keeps the payout after the service.
 */
const { dayOf, toSqlEndOfDay } = require('./paymentWindow');

/** Days left to the client, after the service, to report a problem. */
const HOLD_DAYS = 3;

const eventDay = (request) => dayOf(request?.confirmed_date || request?.preferred_date);

/** Today's calendar day in Belgium, where the services take place. */
const today = (now) => dayOf(new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Brussels' }).format(now));

/** True from the day of the service on, or when no date was ever set. */
function serviceDayReached(request, now = new Date()) {
  const event = eventDay(request);
  return event == null || today(now) >= event;
}

/** Columns to write on a payment that has just been paid. */
function holdPatch(request, now = new Date()) {
  const event = eventDay(request);
  const releaseAt = event == null
    ? null
    : toSqlEndOfDay(Math.max(event, today(now)) + HOLD_DAYS * 86400000);
  return { escrow_status: 'held', auto_release_at: releaseAt };
}

module.exports = { HOLD_DAYS, serviceDayReached, holdPatch };
