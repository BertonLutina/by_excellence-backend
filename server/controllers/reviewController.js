const { resolveClientUserId } = require('../utils/requestClient');
const createEntityController = require('./createEntityController');
const Review = require('../models/Review');
const Payment = require('../models/Payment');
const ServiceRequest = require('../models/ServiceRequest');
const Provider = require('../models/Provider');
const { isAdmin, providerIdForUser, isRequestClient, pickFields } = require('../utils/entityAccess');
const { notifyReviewPublished } = require('../services/notificationService');
const { assessReviewEligibility } = require('../utils/reviewEligibility');
const { aggregateRating } = require('../utils/ratingAggregate');
const { executeSQL } = require('../db/db');

const base = createEntityController(Review, 'Review');

/**
 * Recompute a provider's public rating + review_count from their reviews.
 * Best-effort and non-blocking: the caller fires this after the response is sent,
 * so a stats update never delays or fails the review write.
 */
async function recomputeProviderRating(providerId) {
  const pid = Number(providerId);
  if (!pid) return;
  try {
    const reviews = await Review.findAll({ filters: { provider_id: pid }, limit: 1000 });
    // Les avis d'invités (QR) comptent aussi dans la note publique ; la table peut ne pas exister encore.
    const guests = await executeSQL('SELECT rating FROM event_reviews WHERE provider_id = ?', [pid]).catch(() => []);
    const { rating, review_count } = aggregateRating([...reviews, ...(Array.isArray(guests) ? guests : [])]);
    await Provider.update(pid, { rating, review_count });
  } catch (err) {
    console.warn('[recomputeProviderRating] failed:', err.message);
  }
}

/** Fields the review author may edit. */
const AUTHOR_FIELDS = ['rating', 'comment'];
/** Fields the reviewed provider may edit (public response). */
const PROVIDER_FIELDS = ['provider_response', 'provider_response_date'];
/** Public review payload: never leak who booked, nor which request. */
const PUBLIC_REVIEW_FIELDS = [
  'id', 'provider_id', 'rating', 'comment',
  'provider_response', 'provider_response_date', 'created_at', 'updated_date',
];

function presentReview(row, full) {
  if (!row || full) return row;
  const out = {};
  for (const key of PUBLIC_REVIEW_FIELDS) out[key] = row[key];
  return out;
}

async function viewerProviderId(user) {
  if (user?.role !== 'provider' || user?.id == null) return null;
  return providerIdForUser(user.id);
}

async function canSeeReviewLinks(user, row, cachedProviderId) {
  if (isAdmin(user)) return true;
  const userId = user?.id != null ? Number(user.id) : null;
  if (!userId || !row) return false;
  if (Number(row.client_id) === userId) return true;
  const pid = cachedProviderId !== undefined ? cachedProviderId : await viewerProviderId(user);
  return pid != null && Number(row.provider_id) === pid;
}

async function isAssignedProvider(requestId, userId) {
  if (requestId == null || userId == null) return false;
  const pid = await providerIdForUser(userId);
  if (pid == null) return false;
  const request = await ServiceRequest.findById(requestId);
  return request != null && Number(request.provider_id) === pid;
}

module.exports = {
  ...base,

  getAll: async (req, res) => {
    try {
      const { sort, limit, offset, include_total, ...filters } = req.query;
      void include_total;
      const user = req.user;
      const userId = user?.id != null ? Number(user.id) : null;

      if (!isAdmin(user)) {
        if (filters.client_id != null && Number(filters.client_id) !== userId) {
          delete filters.client_id;
        }
        if (filters.request_id != null && filters.request_id !== '') {
          const allowed = user?.role === 'provider'
            ? await isAssignedProvider(filters.request_id, userId)
            : await isRequestClient(filters.request_id, userId);
          if (!allowed) return res.json([]);
        } else if (filters.provider_id == null || filters.provider_id === '') {
          if (user?.role === 'provider') {
            const pid = await providerIdForUser(userId);
            if (pid == null) return res.json([]);
            filters.provider_id = pid;
          } else {
            if (!userId) return res.status(401).json({ error: 'Unauthorized' });
            filters.client_id = userId;
          }
        }
      }

      const rows = await Review.findAll({ filters, sort, limit, offset });
      const pid = await viewerProviderId(user);
      const payload = [];
      for (const row of Array.isArray(rows) ? rows : []) {
        payload.push(presentReview(row, await canSeeReviewLinks(user, row, pid)));
      }
      return res.json(payload);
    } catch (err) {
      return res.status(500).json({ error: err.message });
    }
  },

  getOne: async (req, res) => {
    try {
      const row = await Review.findById(req.params.id);
      if (!row) return res.status(404).json({ error: 'Not found' });
      return res.json(presentReview(row, await canSeeReviewLinks(req.user, row)));
    } catch (err) {
      return res.status(500).json({ error: err.message });
    }
  },

  create: async (req, res) => {
    try {
      const body = { ...(req.body || {}) };
      // Author is always the caller (spoof-proof), except for admins.
      if (!isAdmin(req.user)) body.client_id = req.user?.id;

      // Trust gate: non-admins may only review a real, completed, paid booking,
      // and only once. Admins (e.g. backfills / moderation) bypass this.
      if (!isAdmin(req.user)) {
        const requestId = body.request_id;
        if (requestId == null) {
          return res.status(400).json({ error: 'request_id is required' });
        }
        const request = await ServiceRequest.findById(requestId);
        const [payments, existingReviews] = await Promise.all([
          Payment.findAll({ filters: { request_id: requestId }, limit: 200 }),
          Review.findAll({ filters: { request_id: requestId }, limit: 200 }),
        ]);

        const verdict = assessReviewEligibility({
          // Who the request belongs to, whichever kind of number it stores.
          request: request && { ...request, client_id: await resolveClientUserId(request) },
          payments,
          existingReviews,
          clientId: req.user?.id,
          providerId: body.provider_id,
          rating: body.rating,
        });
        if (!verdict.ok) {
          const code = verdict.reason === 'already_reviewed' ? 409 : 403;
          return res.status(code).json({ error: 'Review not allowed', reason: verdict.reason });
        }
        // Trust the booking, not the client, for who is being reviewed.
        body.provider_id = verdict.providerId;
      }

      req.body = body;
      const out = await base.create(req, res);
      recomputeProviderRating(body.provider_id); // fire-and-forget after response
      if (res.statusCode < 300) {
        notifyReviewPublished(body).catch((e) => {
          console.warn('[Review create] notify failed:', e.message);
        });
      }
      return out;
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  },

  update: async (req, res) => {
    try {
      const before = await Review.findById(req.params.id);
      if (!before) return res.status(404).json({ error: 'Not found' });

      if (!isAdmin(req.user)) {
        const userId = req.user?.id != null ? Number(req.user.id) : null;
        const isAuthor = userId != null && Number(before.client_id) === userId;
        const pid = await providerIdForUser(userId);
        const isReviewedProvider = pid != null && Number(before.provider_id) === pid;

        const allowed = isAuthor ? AUTHOR_FIELDS : isReviewedProvider ? PROVIDER_FIELDS : null;
        if (!allowed) return res.status(403).json({ error: 'Forbidden' });

        const [filtered, rejected] = pickFields(req.body, allowed);
        if (rejected.length) {
          return res.status(403).json({ error: `Cannot modify: ${rejected.join(', ')}` });
        }
        req.body = filtered;
      }
      const out = await base.update(req, res);
      recomputeProviderRating(before.provider_id); // rating may have changed
      return out;
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  },

  remove: async (req, res) => {
    try {
      const before = await Review.findById(req.params.id);
      if (!before) return res.status(404).json({ error: 'Not found' });
      const userId = req.user?.id != null ? Number(req.user.id) : null;
      const isAuthor = userId != null && Number(before.client_id) === userId;
      if (!isAdmin(req.user) && !isAuthor) return res.status(403).json({ error: 'Forbidden' });
      const out = await base.remove(req, res);
      recomputeProviderRating(before.provider_id); // recompute after deletion
      return out;
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  },
};
