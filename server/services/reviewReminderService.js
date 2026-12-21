'use strict';

/**
 * Rappel unique au client, après une mission terminée : « Comment s'est passée la prestation ? ».
 * Passe chaque nuit (cron). Pas de colonne en plus : un rappel déjà envoyé se retrouve dans `notifications`.
 */

const { executeSQL } = require('../db/db');
const { resolveClientUserId } = require('../utils/requestClient');
const notifications = require('./notificationService');

/** Fenêtre : mission terminée depuis au moins 1 jour, au plus 14 jours. */
const SQL_CANDIDATES = `
  SELECT r.id, r.client_id, r.client_email, r.provider_id,
         COALESCE(NULLIF(TRIM(p.company_name), ''), p.display_name) AS provider_name
    FROM service_requests r
    JOIN providers p ON p.id = r.provider_id
   WHERE r.status = 'completed'
     AND DATE(COALESCE(r.confirmed_date, r.preferred_date, r.updated_date)) BETWEEN DATE_SUB(CURDATE(), INTERVAL 14 DAY) AND DATE_SUB(CURDATE(), INTERVAL 1 DAY)
     AND NOT EXISTS (SELECT 1 FROM reviews v WHERE v.request_id = r.id)
   LIMIT 200`;

async function sendReviewReminders() {
  const rows = await executeSQL(SQL_CANDIDATES, []);
  let sent = 0;
  for (const r of Array.isArray(rows) ? rows : []) {
    try {
      const userId = await resolveClientUserId(r);
      if (!userId) continue;
      const already = await executeSQL(
        "SELECT 1 AS ok FROM notifications WHERE user_id = ? AND type = 'review_reminder' AND JSON_EXTRACT(payload, '$.request_id') = ? LIMIT 1",
        [userId, r.id],
      );
      if (Array.isArray(already) && already.length) continue;
      const row = await notifications.insertNotification(userId, {
        type: 'review_reminder',
        title: 'Comment s’est passée votre prestation ?',
        body: `Notez ${r.provider_name || 'votre prestataire'} : cela aide les autres clients et ne prend qu’une minute.`,
        payload: { request_id: r.id },
      });
      if (row) sent += 1;
    } catch (err) {
      console.warn('[reviewReminders] skipped request', r.id, err.message);
    }
  }
  return { candidates: Array.isArray(rows) ? rows.length : 0, sent };
}

module.exports = { sendReviewReminders, SQL_CANDIDATES };
