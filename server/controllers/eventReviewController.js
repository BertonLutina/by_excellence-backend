const crypto = require('crypto');
const { executeSQL } = require('../db/db');
const { isAdmin, providerIdForUser } = require('../utils/entityAccess');
const { aggregateRating } = require('../utils/ratingAggregate');
const { reviewWindow, MAX_GUEST_REVIEWS_PER_MISSION } = require('../utils/eventReviewPolicy');
const { ownedRequestSql } = require('../utils/requestClient');

/** Statuts d'une mission réellement engagée : seuls ceux-là ont un QR d'avis. */
const MISSION_STATUSES = ['deposit_paid', 'date_confirmed', 'final_payment_pending', 'completed'];
const TOKEN_RE = /^[a-f0-9]{32}$/;

const first = (rows) => (Array.isArray(rows) ? rows[0] : rows) || null;

/** « Marie Dupont » → « Marie D. » : on n'affiche jamais le nom complet d'un invité. */
function shortName(fullName) {
  const parts = String(fullName || '').trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return 'Invité';
  const given = parts[0].slice(0, 30);
  return parts.length > 1 ? `${given} ${parts[parts.length - 1][0].toUpperCase()}.` : given;
}

function cleanComment(v) {
  if (v == null) return '';
  return String(v).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').trim().slice(0, 1000);
}

/** Note publique du prestataire = avis de réservation + avis d'invités (QR). */
async function recomputeProviderRating(providerId) {
  const pid = Number(providerId);
  if (!pid) return;
  try {
    const [booked, guests] = await Promise.all([
      executeSQL('SELECT rating FROM reviews WHERE provider_id = ?', [pid]),
      executeSQL('SELECT rating FROM event_reviews WHERE provider_id = ?', [pid]),
    ]);
    const { rating, review_count } = aggregateRating([...(booked || []), ...(guests || [])]);
    await executeSQL('UPDATE providers SET rating = ?, review_count = ? WHERE id = ?', [rating, review_count, pid]);
  } catch (err) {
    console.warn('[eventReviews] recompute failed:', err.message);
  }
}

async function linkByToken(token) {
  if (typeof token !== 'string' || !TOKEN_RE.test(token)) return null;
  return first(await executeSQL(
    `SELECT l.request_id, l.provider_id, r.status, r.event_type, r.event_location,
            COALESCE(r.confirmed_date, r.preferred_date) AS event_date,
            COALESCE(NULLIF(TRIM(p.company_name), ''), p.display_name) AS provider_name, p.photo_url AS provider_photo
       FROM review_links l
       JOIN service_requests r ON r.id = l.request_id
       JOIN providers p ON p.id = l.provider_id
      WHERE l.token = ? LIMIT 1`, [token]));
}

module.exports = {
  MISSION_STATUSES,
  shortName,
  recomputeProviderRating,

  /** Le prestataire de la mission (ou un admin) obtient le lien secret à afficher en QR. */
  createLink: async (req, res) => {
    try {
      const requestId = Number(req.body?.request_id);
      if (!Number.isInteger(requestId) || requestId <= 0) return res.status(400).json({ error: 'request_id is required' });
      const request = first(await executeSQL('SELECT id, provider_id, status FROM service_requests WHERE id = ? LIMIT 1', [requestId]));
      if (!request) return res.status(404).json({ error: 'Not found' });
      if (!isAdmin(req.user)) {
        const pid = req.user?.role === 'provider' ? await providerIdForUser(req.user.id) : null;
        if (pid == null || Number(request.provider_id) !== Number(pid)) return res.status(403).json({ error: 'Forbidden' });
      }
      if (!MISSION_STATUSES.includes(request.status)) return res.status(409).json({ error: 'Mission not confirmed yet', reason: 'not_confirmed' });

      let row = first(await executeSQL('SELECT token FROM review_links WHERE request_id = ? LIMIT 1', [requestId]));
      if (!row) {
        const token = crypto.randomBytes(16).toString('hex');
        await executeSQL('INSERT INTO review_links (request_id, provider_id, token) VALUES (?, ?, ?)', [requestId, request.provider_id, token]);
        row = { token };
      }
      return res.status(201).json({ token: row.token, request_id: requestId });
    } catch (err) {
      return res.status(500).json({ error: 'Server error' });
    }
  },

  /** L'invité connecté scanne le QR : il voit pour quelle mission il va noter. */
  getLink: async (req, res) => {
    try {
      const link = await linkByToken(req.params.token);
      if (!link) return res.status(404).json({ error: 'Not found' });
      const mine = first(await executeSQL('SELECT rating, comment FROM event_reviews WHERE request_id = ? AND user_id = ? LIMIT 1', [link.request_id, req.user.id]));
      const win = reviewWindow(link.event_date);
      return res.json({
        window: win.state,
        opens_on: win.opensOn,
        provider: { id: link.provider_id, name: link.provider_name, photo_url: link.provider_photo },
        event: { type: link.event_type, date: link.event_date, location: link.event_location },
        reviewed: !!mine,
        my_review: mine,
      });
    } catch (err) {
      return res.status(500).json({ error: 'Server error' });
    }
  },

  /** Un compte client = un avis par mission. Le prestataire ne peut pas se noter lui-même. */
  submit: async (req, res) => {
    try {
      const link = await linkByToken(req.params.token);
      if (!link) return res.status(404).json({ error: 'Not found' });
      if (!MISSION_STATUSES.includes(link.status)) return res.status(409).json({ error: 'Mission not confirmed yet', reason: 'not_confirmed' });
      if (req.user?.role === 'provider') {
        const pid = await providerIdForUser(req.user.id);
        if (pid != null && Number(pid) === Number(link.provider_id)) return res.status(403).json({ error: 'Forbidden' });
      }
      const rating = Number(req.body?.rating);
      if (!Number.isInteger(rating) || rating < 1 || rating > 5) return res.status(400).json({ error: 'rating must be an integer between 1 and 5' });
      const comment = cleanComment(req.body?.comment);

      // Pas avant le jour de l'événement, ni plus de 14 jours après.
      const win = reviewWindow(link.event_date);
      if (win.state !== 'open') return res.status(409).json({ error: 'Review window closed', reason: win.state === 'too_early' ? 'too_early' : 'expired', opens_on: win.opensOn });

      const who = first(await executeSQL('SELECT full_name, is_email_verified FROM users WHERE id = ? LIMIT 1', [req.user.id]));
      // Un compte jetable ne suffit pas : l'adresse email doit être vérifiée.
      if (!who || !Number(who.is_email_verified)) return res.status(403).json({ error: 'Email not verified', reason: 'email_not_verified' });
      // Le client qui a réservé note la prestation depuis sa demande (avis « client vérifié »), pas via le QR.
      const owner = first(await executeSQL(`SELECT 1 AS ok FROM service_requests r WHERE r.id = ? AND ${ownedRequestSql('r')} LIMIT 1`, [link.request_id, req.user.id]));
      if (owner) return res.status(403).json({ error: 'Use the booking review', reason: 'use_booking_review' });
      const count = first(await executeSQL('SELECT COUNT(*) AS n FROM event_reviews WHERE request_id = ?', [link.request_id]));
      if (Number(count?.n || 0) >= MAX_GUEST_REVIEWS_PER_MISSION) return res.status(409).json({ error: 'Too many reviews for this mission', reason: 'too_many' });
      try {
        await executeSQL(
          'INSERT INTO event_reviews (request_id, provider_id, user_id, author_name, rating, comment) VALUES (?, ?, ?, ?, ?, ?)',
          [link.request_id, link.provider_id, req.user.id, shortName(who?.full_name), rating, comment || null]);
      } catch (e) {
        if (e && (e.code === 'ER_DUP_ENTRY' || e.errno === 1062)) return res.status(409).json({ error: 'Already reviewed', reason: 'already_reviewed' });
        throw e;
      }
      recomputeProviderRating(link.provider_id);
      return res.status(201).json({ ok: true });
    } catch (err) {
      return res.status(500).json({ error: 'Server error' });
    }
  },

  /** Avis publics d'un prestataire (feuille « avis » du fil). Lecture ouverte, sans donnée personnelle. */
  listForProvider: async (req, res) => {
    try {
      const pid = Number(req.params.providerId);
      if (!Number.isInteger(pid) || pid <= 0) return res.status(400).json({ error: 'Invalid provider' });
      const [guests, booked] = await Promise.all([
        executeSQL('SELECT id, author_name, rating, comment, created_at FROM event_reviews WHERE provider_id = ? ORDER BY id DESC LIMIT 50', [pid]),
        executeSQL('SELECT id, rating, comment, provider_response, created_at FROM reviews WHERE provider_id = ? ORDER BY id DESC LIMIT 50', [pid]),
      ]);
      const items = [
        ...(guests || []).map((r) => ({ id: `g${r.id}`, kind: 'guest', author: r.author_name || 'Invité', rating: Number(r.rating), comment: r.comment || '', response: null, created_at: r.created_at, source: 'guest' })),
        ...(booked || []).map((r) => ({ id: `b${r.id}`, kind: 'client', author: 'Client vérifié', rating: Number(r.rating), comment: r.comment || '', response: r.provider_response || null, created_at: r.created_at, source: 'booking' })),
      ].sort((a, b) => new Date(b.created_at) - new Date(a.created_at)).slice(0, 50);
      const { rating, review_count } = aggregateRating(items);
      return res.json({ rating, count: review_count, items });
    } catch (err) {
      return res.status(500).json({ error: 'Server error' });
    }
  },
};
