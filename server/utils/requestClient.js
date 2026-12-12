const { executeSQL } = require('../db/db');

const first = (rows) => (Array.isArray(rows) ? rows[0] : rows);

async function userIdWhere(sql, value) {
  const userId = first(await executeSQL(sql, [value]))?.user_id;
  return userId ? Number(userId) : null;
}

async function emailOf(userId) {
  const email = first(await executeSQL('SELECT email FROM users WHERE id = ?', [userId]))?.email;
  return String(email || '').trim().toLowerCase();
}

/**
 * users.id of the person a request belongs to, to address them.
 * service_requests.client_id normally holds that id; old rows hold a clients.id.
 * The same number can exist in both, so the account id wins unless the request's
 * e-mail points at the old one.
 */
async function resolveClientUserId(request) {
  if (!request?.client_id) return null;
  const id = Number(request.client_id);
  const account = await userIdWhere('SELECT user_id FROM clients WHERE user_id = ?', id);
  const legacy = await userIdWhere('SELECT user_id FROM clients WHERE id = ?', id);
  if (account && legacy && account !== legacy) {
    const wanted = String(request.client_email || '').trim().toLowerCase();
    if (wanted && (await emailOf(account)) !== wanted && (await emailOf(legacy)) === wanted) return legacy;
    return account;
  }
  return account || legacy || id;
}

/**
 * The same rule as resolveClientUserId, in SQL, for list queries: true when the
 * request aliased `r` belongs to the one user id bound to its `?`.
 */
function ownedRequestSql(r) {
  const emailMatches = (user) => `LOWER(${user}.email) = LOWER(${r}.client_email)`;
  return `COALESCE(
    (SELECT l.user_id FROM clients l INNER JOIN users lu ON lu.id = l.user_id
      WHERE l.id = ${r}.client_id AND ${emailMatches('lu')}
      AND NOT EXISTS (SELECT 1 FROM users au WHERE au.id = ${r}.client_id AND ${emailMatches('au')})),
    (SELECT a.user_id FROM clients a WHERE a.user_id = ${r}.client_id LIMIT 1),
    (SELECT o.user_id FROM clients o WHERE o.id = ${r}.client_id),
    ${r}.client_id
  ) = ?`;
}

module.exports = { resolveClientUserId, ownedRequestSql };
