const WINDOW_OPEN_DAYS = 30;
const WINDOW_CLOSE_DAYS = 7;

function computeFinalPaymentDueDate(eventDate) {
  const d = new Date(eventDate);
  d.setDate(d.getDate() - WINDOW_CLOSE_DAYS);
  d.setHours(23, 59, 59, 0);
  return d;
}

function getPaymentWindowStatus(eventDate) {
  if (!eventDate) return { status: 'no_date', daysUntilEvent: null, dueDate: null };
  const now = new Date();
  const event = new Date(eventDate);
  const msPerDay = 1000 * 60 * 60 * 24;
  const daysUntilEvent = Math.floor((event - now) / msPerDay);
  const dueDate = computeFinalPaymentDueDate(event);

  if (daysUntilEvent > WINDOW_OPEN_DAYS) {
    return { status: 'not_yet', daysUntilEvent, daysUntilOpen: daysUntilEvent - WINDOW_OPEN_DAYS, dueDate };
  }
  if (daysUntilEvent <= 0) {
    return { status: 'overdue', daysUntilEvent, dueDate };
  }
  // J-7 is the last valid day (due_date is set to 23:59:59 that day), so < not <=
  if (daysUntilEvent < WINDOW_CLOSE_DAYS) {
    return { status: 'overdue', daysUntilEvent, dueDate };
  }
  return { status: 'open', daysUntilEvent, dueDate };
}

/** A calendar day as a UTC timestamp, from a DATE column or an ISO string. */
function dayOf(value) {
  if (!value) return null;
  if (value instanceof Date) return Date.UTC(value.getFullYear(), value.getMonth(), value.getDate());
  const [y, m, d] = String(value).slice(0, 10).split('-').map(Number);
  return y && m && d ? Date.UTC(y, m - 1, d) : null;
}

const toSqlEndOfDay = (day) => `${new Date(day).toISOString().slice(0, 10)} 23:59:59`;

/**
 * Due date of instalment `index` of `total`: spread evenly from today, the last
 * one WINDOW_CLOSE_DAYS before the event. Null when the event has no date.
 */
function installmentDueDate(eventDate, index, total, now = new Date()) {
  const event = dayOf(eventDate);
  if (event == null) return null;
  const today = dayOf(now.toISOString());
  const last = Math.max(today, event - WINDOW_CLOSE_DAYS * 86400000);
  const days = Math.round(((last - today) / 86400000) * (Number(index) || 1) / (Number(total) || 1));
  return toSqlEndOfDay(today + days * 86400000);
}

module.exports = { dayOf, toSqlEndOfDay, installmentDueDate, computeFinalPaymentDueDate, getPaymentWindowStatus, WINDOW_OPEN_DAYS, WINDOW_CLOSE_DAYS };
