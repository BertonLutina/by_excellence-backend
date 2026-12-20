const { ownedRequestSql } = require('../utils/requestClient');
const createEntityController = require('./createEntityController');
const Offer = require('../models/Offer');
const ServiceRequest = require('../models/ServiceRequest');
const { executeSQL } = require('../db/db');
const {
  notifyOfferStatusChange,
  notifyInstallmentRequested,
  notifyInstallmentDecision, notifyProviderAgreed,
} = require('../services/notificationService');
const { applyOfferFinancials, offerTotalMismatch } = require('../utils/offerFinancials');
const { getEffectiveCommissionPercent } = require('../utils/commission');
const { providerCanCreateOffer } = require('../services/serviceRequestCollaborationService');
const { attachSplitToOfferBody } = require('../services/providerPartnershipService');
const { isAdmin, providerIdForUser, isOfferProvider, isOfferClient, pickFields } = require('../utils/entityAccess');
const { clampLimit, clampOffset } = require('../utils/sqlQueryGuards');

const base = createEntityController(Offer, 'Offer');

/** Fields a client may touch on an offer of their own request (accept/reject + installments). */
const CLIENT_OFFER_FIELDS = ['status', 'installment_requested', 'installment_count', 'installment_status'];
const CLIENT_OFFER_STATUSES = new Set(['accepted', 'rejected']);

/**
 * A provider's offer is theirs only until the admin sends it to the client:
 * after that it is locked, and the only status they may set is the submission
 * to the admin. Installment decisions never belong to them.
 */
const PROVIDER_EDITABLE_STATUSES = new Set(['draft', 'sent_to_admin']);
const PROVIDER_FORBIDDEN_FIELDS = ['installment_requested', 'installment_count', 'installment_status'];
/** The provider's yes or no to instalments: written only through providerAnswer. */
const PROVIDER_ANSWERS = new Set(['approved', 'rejected']);

/**
 * A client may ask to pay in instalments, once, on an offer they have received.
 * Returns why the request is refused, or null. The decision is the admin's.
 */
function clientInstallmentRefusal(offer, body) {
  if (!PROVIDER_FORBIDDEN_FIELDS.some((key) => key in body)) return null;
  if (offer.status !== 'sent_to_client') return 'Instalments can only be requested on an offer awaiting your answer';
  if (Number(offer.installment_requested) || offer.installment_status) return 'Instalments have already been requested';
  if (body.installment_status !== 'pending' || !body.installment_requested) {
    return 'Clients can only request instalments, not decide them';
  }
  const count = Number(body.installment_count);
  if (!Number.isInteger(count) || count < 2 || count > 5) return 'Choose between 2 and 5 instalments';
  return null;
}

const offerLocked = (res) =>
  res.status(403).json({
    error: 'This offer can no longer be changed: it has been reviewed by the administration',
    code: 'OFFER_LOCKED',
  });

const statusForbidden = (res) =>
  res.status(403).json({ error: 'Providers can only submit an offer to the administration' });

/**
 * The provider's answer to an instalment request: the one change allowed on an
 * offer already sent to the client. Returns the fields to write, or null.
 */
function providerAnswer(offer, body) {
  const answer = body.installment_provider_status;
  if (Object.keys(body).length !== 1 || !PROVIDER_ANSWERS.has(answer)) return null;
  if (offer.status !== 'sent_to_client' || offer.installment_status !== 'pending') return null;
  if (offer.installment_provider_status) return null;
  // A refusal ends the request: the client pays the balance at once.
  return answer === 'rejected'
    ? { installment_provider_status: answer, installment_status: 'rejected' }
    : { installment_provider_status: answer };
}

function withoutProviderForbidden(body) {
  const out = { ...body };
  for (const key of PROVIDER_FORBIDDEN_FIELDS) delete out[key];
  return out;
}

async function loadProvider(providerId) {
  const rows = await executeSQL(
    'SELECT id, provider_tier, premium_commission_percent FROM providers WHERE id = ? LIMIT 1',
    [providerId]
  );
  const list = Array.isArray(rows) ? rows : rows ? [rows] : [];
  return list[0] || null;
}

async function attachPartnershipFromRequest(body) {
  const requestId = Number(body?.request_id);
  if (!Number.isFinite(requestId) || requestId <= 0) return body;
  const rows = await executeSQL('SELECT partnership_id FROM service_requests WHERE id = ? LIMIT 1', [requestId]);
  const request = Array.isArray(rows) ? rows[0] : rows;
  const partnershipId = Number(request?.partnership_id);
  if (!Number.isFinite(partnershipId) || partnershipId <= 0) {
    return { ...body, partnership_id: body.partnership_id ?? null };
  }
  return attachSplitToOfferBody(body, partnershipId);
}

async function prepareOfferBody(body) {
  const providerId = body?.provider_id;
  if (!providerId) return body;
  const provider = await loadProvider(providerId);
  if (!provider) throw new Error('Invalid provider_id');
  const priced = applyOfferFinancials(body, provider);
  return attachPartnershipFromRequest(priced);
}

/** Filters a non-admin may pass to the list endpoint. */
const LIST_FILTERS = ['request_id', 'provider_id', 'status'];

module.exports = {
  ...base,

  /**
   * List offers scoped to the caller (anti-IDOR). The generic CRUD getAll
   * served every offer of the platform (amounts, margins, clients) to any
   * authenticated account.
   *   admin    -> unrestricted (base behavior)
   *   provider -> only offers of their own provider profile
   *   client   -> only offers attached to their own service requests
   */
  getAll: async (req, res) => {
    try {
      if (isAdmin(req.user)) return base.getAll(req, res);

      const userId = req.user?.id != null ? Number(req.user.id) : null;
      if (!userId) return res.status(401).json({ error: 'Unauthorized' });

      const conditions = [];
      const values = [];
      for (const key of LIST_FILTERS) {
        const v = req.query[key];
        if (v != null && v !== '') {
          conditions.push(`o.\`${key}\` = ?`);
          values.push(v);
        }
      }

      if (req.user?.role === 'provider') {
        const pid = await providerIdForUser(userId);
        if (pid == null) return res.json([]);
        conditions.push('o.provider_id = ?');
        values.push(pid);
      } else {
        // client (and any other role): own requests only.
        conditions.push(ownedRequestSql('r'));
        values.push(userId);
      }

      const where = `WHERE ${conditions.join(' AND ')}`;
      const safeLimit = clampLimit(req.query.limit);
      const safeOffset = clampOffset(req.query.offset);
      const sql = `SELECT o.* FROM \`offers\` o
        JOIN \`service_requests\` r ON o.request_id = r.id
        ${where} ORDER BY o.\`created_at\` DESC LIMIT ${safeLimit} OFFSET ${safeOffset}`;
      const rows = await executeSQL(sql, values);
      res.json(Array.isArray(rows) ? rows : []);
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  },

  // Object-level authorization (anti-IDOR): only the owning provider, the
  // client of the request the offer answers, or an admin may read an offer.
  getOne: async (req, res) => {
    try {
      const row = await Offer.findById(req.params.id);
      if (!row) return res.status(404).json({ error: 'Not found' });
      if (!isAdmin(req.user)) {
        const allowed =
          (await isOfferProvider(row, req.user?.id)) || (await isOfferClient(row, req.user?.id));
        if (!allowed) return res.status(403).json({ error: 'Forbidden' });
      }
      res.json(row);
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  },

  create: async (req, res) => {
    try {
      let raw = req.body && typeof req.body === 'object' ? req.body : {};
      const requestId = raw.request_id;
      const providerId = raw.provider_id;
      // Object-level authorization: a non-admin may only create offers for their own provider profile.
      if (!isAdmin(req.user)) {
        const ownPid = await providerIdForUser(req.user?.id);
        if (ownPid == null || Number(providerId) !== ownPid) {
          return res.status(403).json({ error: 'You can only create offers for your own provider profile' });
        }
        if (raw.status && !PROVIDER_EDITABLE_STATUSES.has(raw.status)) return statusForbidden(res);
        raw = withoutProviderForbidden(raw);
        delete raw.installment_provider_status;
      }
      if (requestId && providerId) {
        const allowed = await providerCanCreateOffer(requestId, providerId);
        if (!allowed) {
          return res.status(403).json({ error: 'Provider is not allowed to create an offer on this request' });
        }
      }
      const body = await prepareOfferBody(raw);
      const row = await Offer.create(body);
      // A submitted offer waits for the admin: without this nobody is told.
      if (row?.status === 'sent_to_admin') {
        notifyOfferStatusChange(row.id, row.status).catch((e) => {
          console.warn('[Offer create] notify failed:', e.message);
        });
      }
      res.status(201).json(row);
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  },

  update: async (req, res) => {
    try {
      const before = await Offer.findById(req.params.id);
      if (!before) return res.status(404).json({ error: 'Not found' });

      let body = req.body && typeof req.body === 'object' ? { ...req.body } : {};

      // The admin accepts instalments only once the provider has.
      if (isAdmin(req.user) && body.installment_status === 'approved' && before.installment_provider_status !== 'approved') {
        return res.status(409).json({
          error: 'The provider has not accepted the instalments yet',
          code: 'PROVIDER_APPROVAL_PENDING',
        });
      }

      // Object-level authorization (anti-IDOR).
      if (!isAdmin(req.user)) {
        const ownsAsProvider = await isOfferProvider(before, req.user?.id);
        if (ownsAsProvider && 'installment_provider_status' in body) {
          const answer = providerAnswer(before, body);
          if (!answer) return res.status(403).json({ error: 'This request cannot be answered' });
          const row = await Offer.update(req.params.id, answer);
          const warn = (e) => console.warn('[Offer update] installment notify failed:', e.message);
          if (answer.installment_status) notifyInstallmentDecision(row).catch(warn);
          else notifyProviderAgreed(row).catch(warn);
          return res.json(row);
        }
        if (ownsAsProvider) {
          if (!PROVIDER_EDITABLE_STATUSES.has(before.status)) return offerLocked(res);
          if (body.status != null && body.status !== before.status && body.status !== 'sent_to_admin') {
            return statusForbidden(res);
          }
          // Owning provider: edits the content, but cannot reassign the offer.
          body = withoutProviderForbidden(body);
          delete body.provider_id;
          delete body.request_id;
        } else if (await isOfferClient(before, req.user?.id)) {
          // Client of the request: accept/reject + installment request only.
          const [filtered, rejected] = pickFields(body, CLIENT_OFFER_FIELDS);
          if (rejected.length) {
            return res.status(403).json({ error: `Clients cannot modify: ${rejected.join(', ')}` });
          }
          if (filtered.status != null && !CLIENT_OFFER_STATUSES.has(filtered.status)) {
            return res.status(403).json({ error: 'Clients can only accept or reject an offer' });
          }
          const refusal = clientInstallmentRefusal(before, filtered);
          if (refusal) return res.status(403).json({ error: refusal });
          // An answer is only possible on an offer the admin has sent, for a live request.
          if (filtered.status != null && filtered.status !== before.status) {
            const request = before.status === 'sent_to_client' && (await ServiceRequest.findById(before.request_id));
            if (!request || request.status === 'cancelled') {
              return res.status(403).json({ error: 'This offer is not awaiting your answer' });
            }
          }
          body = filtered;
        } else {
          return res.status(403).json({ error: 'Forbidden' });
        }
      }
      const providerId = body.provider_id ?? before.provider_id;
      // Amounts typed by a non-admin are never trusted: recompute them from the lines.
      const providerSentAmounts = !isAdmin(req.user) && (body.total_amount != null || body.deposit_amount != null);
      if (providerSentAmounts || body.items != null || body.commission_mode != null || body.deposit_percentage != null || body.payment_flow != null) {
        body = await prepareOfferBody({
          ...before,
          ...body,
          provider_id: providerId,
        });
      }

      // The client must never receive a total that its lines do not explain.
      if (body.status === 'sent_to_client' && before.status !== 'sent_to_client') {
        const offer = { ...before, ...body };
        const provider = await loadProvider(offer.provider_id);
        if (offerTotalMismatch(offer, getEffectiveCommissionPercent(provider || {}))) {
          return res.status(409).json({
            error: 'The offer total does not match its lines',
            code: 'OFFER_TOTAL_MISMATCH',
          });
        }
      }

      const row = await Offer.update(req.params.id, body);
      if (!row) return res.status(404).json({ error: 'Not found' });

      // A refused offer puts the request back with the team, as the e-mail link does.
      if (row.status === 'rejected' && before.status === 'sent_to_client') {
        const request = await ServiceRequest.findById(before.request_id);
        if (request?.status === 'offer_sent') {
          const others = await Offer.findAll({
            filters: { request_id: before.request_id, status: 'sent_to_client' }, limit: 1,
          });
          if (!others?.length) await ServiceRequest.update(before.request_id, { status: 'in_review' });
        }
      }

      if (req.body?.status && before?.status && before.status !== row.status) {
        notifyOfferStatusChange(row.id, row.status).catch((e) => {
          console.warn('[Offer update] notify failed:', e.message);
        });
      }

      const installment = req.body?.installment_status;
      if (installment && installment !== before.installment_status) {
        const warn = (e) => console.warn('[Offer update] installment notify failed:', e.message);
        if (installment === 'pending') notifyInstallmentRequested(row).catch(warn);
        else if (isAdmin(req.user)) notifyInstallmentDecision(row).catch(warn);
      }

      res.json(row);
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  },

  remove: async (req, res) => {
    try {
      const before = await Offer.findById(req.params.id);
      if (!before) return res.status(404).json({ error: 'Not found' });
      if (!isAdmin(req.user)) {
        if (!(await isOfferProvider(before, req.user?.id))) {
          return res.status(403).json({ error: 'Forbidden' });
        }
        if (!PROVIDER_EDITABLE_STATUSES.has(before.status)) return offerLocked(res);
      }
      await Offer.delete(req.params.id);
      res.json({ success: true, id: req.params.id });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  },
};
