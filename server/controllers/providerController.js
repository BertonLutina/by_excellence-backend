const Provider = require('../models/Provider');
const { executeSQL } = require('../db/db');
const { notifyProfileReviewed } = require('../services/notificationService');
const { PortfolioImagesParseError } = require('../utils/portfolioImages');
const { normalizeImageCrop, normalizeImagePosition } = require('../utils/imageCrop');
const { serializeProviderRow } = require('../utils/serializeProvider');
const { searchProviders } = require('../discovery/search');
const { attachTags } = require('./tagController');
const {
  computeProviderTier,
  isValidProviderTier,
} = require('../utils/providerTier');
const { isValidPremiumCommissionPercent } = require('../utils/commission');
const { validateBankAccount, cleanNumber } = require('../utils/bankAccount');
const { assertProviderCanBeActivated } = require('../utils/providerTaxIds');
const { sendProviderVatReminder } = require('../services/providerVatReminderService');
const profileReminder = require('../services/providerProfileReminderService');
const { syncTeamWithStructure } = require('../services/providerTeamService');

const ACTIVITY_TYPES = new Set(['service', 'goods', 'both']);

function parseTierFilter(rawTier) {
  if (rawTier === undefined) return { ok: true, value: undefined };
  if (rawTier === null || rawTier === '') return { ok: true, value: null };
  if (!isValidProviderTier(rawTier)) {
    return { ok: false, message: "Invalid tier. Allowed values are 'standard' or 'premium'." };
  }
  return { ok: true, value: rawTier };
}

// Leftover Stripe Connect columns on existing databases must never be writable
// from a client body. Payouts are in-app bank-transfer orders, not Connect accounts.
const STRIPE_CONNECT_FIELDS = [
  'stripe_account_id',
  'stripe_connect_status',
  'stripe_payouts_enabled',
  'stripe_connect_requested_at',
];

/** Phone, contact email, insurance papers and bank account stay off the public catalogue. */
const PUBLIC_HIDDEN_FIELDS = ['phone', 'contact_email', 'insurance_certificate', 'account_country_code', 'international_account_number'];

function canSeePrivateProviderFields(user, row) {
  if (!user || !row) return false;
  if (user.role === 'admin') return true;
  return user.id != null && Number(row.user_id) === Number(user.id);
}

/**
 * Admin list: expose the login email (users.email) as `email` so the table is never blank,
 * falling back from the profile's contact_email. The login email itself is never editable here.
 */
async function attachLoginEmails(rows) {
  const ids = [...new Set(rows.map((r) => r.user_id).filter((v) => v != null))];
  if (!ids.length) return rows;
  const found = await executeSQL(
    `SELECT id, email, is_email_verified FROM users WHERE id IN (${ids.map(() => '?').join(',')})`,
    ids
  );
  const byId = new Map((Array.isArray(found) ? found : []).map((u) => [Number(u.id), u]));
  return rows.map((r) => {
    const u = byId.get(Number(r.user_id));
    return { ...r, login_email: u?.email ?? null, email: r.contact_email || u?.email || null, is_email_verified: u?.is_email_verified };
  });
}

function presentProvider(row, user) {
  const out = serializeProviderRow(row);
  if (!out || canSeePrivateProviderFields(user, row)) return out;
  for (const field of PUBLIC_HIDDEN_FIELDS) delete out[field];
  return out;
}

function normalizeProviderPayload(body = {}, req = null, existing = null) {
  const data = { ...body };
  for (const field of STRIPE_CONNECT_FIELDS) delete data[field];

  if (Object.prototype.hasOwnProperty.call(data, 'premium_commission_percent')) {
    if (!req || req.user?.role !== 'admin') {
      return { ok: false, status: 403, message: 'Only admins can set premium_commission_percent' };
    }
    const p = Number(data.premium_commission_percent);
    if (!isValidPremiumCommissionPercent(p)) {
      return { ok: false, message: 'premium_commission_percent must be 20 or 30' };
    }
    data.premium_commission_percent = p;
  }

  if (Object.prototype.hasOwnProperty.call(data, 'provider_tier') && data.provider_tier !== null && !isValidProviderTier(data.provider_tier)) {
    return {
      ok: false,
      message: "Invalid provider_tier. Allowed values are 'standard' or 'premium'.",
    };
  }

  if (Object.prototype.hasOwnProperty.call(data, 'price_from')) {
    data.provider_tier = computeProviderTier(data.price_from);
  }

  if (Object.prototype.hasOwnProperty.call(data, 'activity_type')) {
    data.activity_type = ACTIVITY_TYPES.has(data.activity_type) ? data.activity_type : 'service';
  }

  if (Object.prototype.hasOwnProperty.call(data, 'suggested_category_type')) {
    data.suggested_category_type = ACTIVITY_TYPES.has(data.suggested_category_type)
      ? data.suggested_category_type
      : 'service';
  }

  if (Object.prototype.hasOwnProperty.call(data, 'suggested_category_name') && data.suggested_category_name != null) {
    data.suggested_category_name = String(data.suggested_category_name).trim().slice(0, 150);
  }

  // Email de contact : modifiable librement, indépendant de l'email de connexion.
  if (Object.prototype.hasOwnProperty.call(data, 'contact_email')) {
    const mail = String(data.contact_email || '').trim().toLowerCase();
    if (mail && (mail.length > 255 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(mail))) {
      return { ok: false, message: 'contact_email is not a valid email address' };
    }
    data.contact_email = mail || null;
  }

  // BCE/KBO is stored as digits only (column is short); VAT is trimmed/uppercased.
  if (Object.prototype.hasOwnProperty.call(data, 'siret') && data.siret != null) {
    const digits = String(data.siret).replace(/\D/g, '').slice(0, 14);
    data.siret = digits || null;
  }
  if (Object.prototype.hasOwnProperty.call(data, 'vat_number') && data.vat_number != null) {
    const vat = String(data.vat_number).replace(/\s/g, '').toUpperCase();
    data.vat_number = vat || null;
  }

  // Compte bancaire : le format dépend du pays (IBAN avec longueur + clé de contrôle, ou numéro local).
  // Sur une mise à jour partielle, on complète avec la valeur déjà en base.
  const touchesBank = ['account_country_code', 'international_account_number'].some((f) => Object.prototype.hasOwnProperty.call(data, f));
  if (touchesBank) {
    const country = Object.prototype.hasOwnProperty.call(data, 'account_country_code') ? data.account_country_code : existing?.account_country_code;
    const number = Object.prototype.hasOwnProperty.call(data, 'international_account_number') ? data.international_account_number : existing?.international_account_number;
    if (!cleanNumber(country) && !cleanNumber(number)) {
      data.account_country_code = null;
      data.international_account_number = null;
    } else {
      const bank = validateBankAccount(country, number);
      if (!bank.ok) return { ok: false, message: bank.message };
      data.account_country_code = bank.country;
      data.international_account_number = bank.number;
    }
  }

  for (const field of ['photo_crop', 'banner_crop']) {
    if (!Object.prototype.hasOwnProperty.call(data, field)) continue;
    const parsed = normalizeImageCrop(data[field]);
    if (!parsed.ok) {
      return { ok: false, message: `${field} must stay inside the image` };
    }
    data[field] = parsed.value;
  }

  if (Object.prototype.hasOwnProperty.call(data, 'banner_position')) {
    const parsed = normalizeImagePosition(data.banner_position);
    if (!parsed.ok) {
      return { ok: false, message: 'banner_position must be {x, y} between 0 and 100' };
    }
    data.banner_position = parsed.value;
  }

  // Status transitions to "active" go through updateStatus (tax-ID checks).
  // Non-admins must never self-activate via the generic update payload.
  if (req?.user?.role !== 'admin') {
    delete data.status;
    delete data.is_verified;
  }

  delete data.structure_type;
  delete data.worker_count;

  return { ok: true, data };
}

function canManageProvider(user, provider) {
  if (user?.role === 'admin') return true;
  if (user?.role !== 'provider') return false;
  return provider?.user_id != null && Number(provider.user_id) === Number(user.id);
}

/** Solo (1 person) vs team; worker_count is headcount on the job (1 solo, ≥2 team). */
function normalizeStructureForWrite(body = {}, existingRow = null) {
  const hasSt = Object.prototype.hasOwnProperty.call(body, 'structure_type');
  const hasWc = Object.prototype.hasOwnProperty.call(body, 'worker_count');
  if (!hasSt && !hasWc) {
    if (!existingRow) return { ok: true, data: { structure_type: 'solo', worker_count: 1 } };
    return { ok: true, data: {} };
  }
  const st = hasSt ? String(body.structure_type) : existingRow?.structure_type || 'solo';
  if (st !== 'solo' && st !== 'team') {
    return { ok: false, message: "structure_type must be 'solo' or 'team'" };
  }
  let n;
  if (hasWc && body.worker_count !== '' && body.worker_count != null) {
    n = parseInt(body.worker_count, 10);
    if (!Number.isFinite(n) || n < 1 || n > 500) {
      return { ok: false, message: 'worker_count must be between 1 and 500' };
    }
  } else if (st === 'solo') {
    n = 1;
  } else {
    const prev = existingRow?.worker_count != null ? parseInt(existingRow.worker_count, 10) : NaN;
    n = Number.isFinite(prev) && prev >= 2 ? prev : 2;
  }
  if (st === 'solo') n = 1;
  if (st === 'team' && n < 2) {
    return { ok: false, message: 'For a team, worker_count must be at least 2' };
  }
  return { ok: true, data: { structure_type: st, worker_count: n } };
}

module.exports = {
  getAll: async (req, res) => {
    try {
      const { sort, limit, offset, tier, include_total, ...filters } = req.query;
      const tierFilter = parseTierFilter(tier);
      if (!tierFilter.ok) return res.status(400).json({ error: tierFilter.message });
      if (tierFilter.value !== undefined) filters.provider_tier = tierFilter.value;

      const rawLimit = Number(limit) || 100;
      const safeLimit = Math.min(Math.max(rawLimit, 1), 500);
      const safeOffset = Math.max(0, parseInt(offset, 10) || 0);
      const rows = await Provider.findAll({ filters, sort, limit: safeLimit, offset: safeOffset });
      let withTags = await attachTags(Array.isArray(rows) ? rows : []);
      if (req.user?.role === 'admin') withTags = await attachLoginEmails(withTags);
      const payload = withTags.map((row) => presentProvider(row, req.user));
      const wantTotal = include_total === '1' || include_total === 'true';
      if (wantTotal) {
        const total = await Provider.countAll({ filters });
        return res.json({ items: payload, total });
      }
      return res.json(payload);
    } catch (err) {
      return res.status(500).json({ error: err.message });
    }
  },

  getOne: async (req, res) => {
    try {
      const row = await Provider.findById(req.params.id);
      if (!row) return res.status(404).json({ error: 'Not found' });
      const [withTags] = await attachTags([row]);
      return res.json(presentProvider(withTags, req.user));
    } catch (err) {
      return res.status(500).json({ error: err.message });
    }
  },

  // Discovery: relevance-ranked search with optional "near me" geo + filters.
  search: async (req, res) => {
    try {
      const q = req.query || {};
      const num = (v) => (v == null || v === '' ? undefined : Number(v));
      const bool = (v) => v === 'true' || v === '1';

      const near =
        num(q.lat) != null && num(q.lng) != null && num(q.radius_km) != null
          ? { lat: num(q.lat), lng: num(q.lng), radiusKm: num(q.radius_km) }
          : undefined;

      const criteria = {
        query: q.query || q.q || undefined,
        categoryId: num(q.category_id),
        tags: String(q.tags || '').split(',').map((t) => t.trim()).filter(Boolean).slice(0, 10),
        city: q.city || undefined,
        tier: q.tier || undefined,
        verifiedOnly: bool(q.verified),
        minRating: num(q.min_rating),
        priceMin: num(q.price_min),
        priceMax: num(q.price_max),
        near,
        limit: Math.min(Math.max(num(q.limit) || 50, 1), 200),
      };

      // Load candidates (active providers) and rank in-memory. As the catalog
      // grows, push the equality filters into Provider.findAll and rank the rest.
      const rows = await Provider.findAll({ filters: { status: 'active' }, limit: 1000 });
      const ranked = searchProviders(await attachTags(rows), criteria);
      // Serialize each row but keep the ranking fields the search added.
      const items = ranked.map((p) => ({
        ...presentProvider(p, req.user),
        _score: p._score,
        ...(p._distanceKm != null ? { _distanceKm: p._distanceKm } : {}),
      }));
      return res.json({ items, count: ranked.length });
    } catch (err) {
      return res.status(500).json({ error: err.message });
    }
  },

  create: async (req, res) => {
    try {
      // Prevent registering a provider profile under someone else's user_id.
      // The signup form always sends the caller's own id; only admins may set
      // a different one (e.g. back-office provider creation on someone's behalf).
      const requestedUserId = req.body?.user_id;
      if (req.user?.role !== 'admin') {
        if (requestedUserId != null && String(requestedUserId) !== String(req.user?.id)) {
          return res.status(403).json({ error: 'Cannot create a provider profile for another user' });
        }
        req.body.user_id = req.user?.id;
      }

      const normalized = normalizeProviderPayload(req.body, req);
      if (!normalized.ok) return res.status(normalized.status || 400).json({ error: normalized.message });

      const struct = normalizeStructureForWrite(req.body, null);
      if (!struct.ok) return res.status(400).json({ error: struct.message });

      const createData = { ...normalized.data, ...struct.data };
      if (createData.status === 'active') {
        const gate = assertProviderCanBeActivated(createData);
        if (!gate.ok) {
          return res.status(422).json({
            error: gate.error,
            code: gate.code,
            missing: gate.missing,
          });
        }
      }

      const row = await Provider.create(createData);
      return res.status(201).json(serializeProviderRow(row));
    } catch (err) {
      return res.status(500).json({ error: err.message });
    }
  },

  update: async (req, res) => {
    try {
      const existing = await Provider.findById(req.params.id);
      if (!existing) return res.status(404).json({ error: 'Not found' });
      if (!canManageProvider(req.user, existing)) return res.status(403).json({ error: 'Forbidden' });

      // IDOR guard: only the provider's own owner or an admin may edit this
      // row. The generic PUT /:id endpoint previously had no ownership check
      // at all — any authenticated user could edit any other provider's
      // profile (siret, price_from, bank/legal fields, ...).
      const isOwner = req.user?.id != null && String(existing.user_id) === String(req.user.id);
      if (!isOwner && req.user?.role !== 'admin') {
        return res.status(403).json({ error: 'Forbidden' });
      }

      const normalized = normalizeProviderPayload(req.body, req, existing);
      if (!normalized.ok) return res.status(normalized.status || 400).json({ error: normalized.message });

      const struct = normalizeStructureForWrite(req.body, existing);
      if (!struct.ok) return res.status(400).json({ error: struct.message });

      const updateData = { ...normalized.data, ...struct.data };
      // Tax IDs are only required when *becoming* active (or via updateStatus).
      // Applying the gate on every edit blocked saving TVA/BCE for already-active
      // providers (and any profile save while one of the two was still empty).
      const becomingActive =
        Object.prototype.hasOwnProperty.call(updateData, 'status') &&
        updateData.status === 'active' &&
        existing.status !== 'active';
      if (becomingActive) {
        const gate = assertProviderCanBeActivated({ ...existing, ...updateData });
        if (!gate.ok) {
          return res.status(422).json({
            error: gate.error,
            code: gate.code,
            missing: gate.missing,
          });
        }
      }

      const row = await Provider.update(req.params.id, updateData);
      if (!row) return res.status(404).json({ error: 'Not found' });
      // Seul(e) ↔ Équipe : les membres sont archivés (jamais supprimés) ou restaurés.
      const nextStructure = struct.data.structure_type;
      if (nextStructure && nextStructure !== (existing.structure_type || 'solo')) {
        await syncTeamWithStructure(existing.id, nextStructure).catch((e) => {
          console.warn('[provider] team sync failed:', e.message);
        });
      }
      return res.json(serializeProviderRow(row));
    } catch (err) {
      if (err instanceof PortfolioImagesParseError) {
        return res.status(400).json({ error: err.message });
      }
      return res.status(500).json({ error: err.message });
    }
  },

  updateStatus: async (req, res) => {
    try {
      const status = req.body?.status;
      if (!['active', 'inactive', 'pending'].includes(status)) {
        return res.status(400).json({ error: "Invalid status. Allowed values: active, inactive, pending" });
      }
      const existing = await Provider.findById(req.params.id);
      if (!existing) return res.status(404).json({ error: 'Not found' });

      if (status === 'active') {
        const gate = assertProviderCanBeActivated(existing);
        if (!gate.ok) {
          return res.status(422).json({
            error: gate.error,
            code: gate.code,
            missing: gate.missing,
          });
        }
      }

      const row = await Provider.update(req.params.id, { status });
      if (status === 'active' && existing.status !== 'active') {
        notifyProfileReviewed(existing.id, 'activated').catch((e) => {
          console.warn('[Provider status] notify failed:', e.message);
        });
      }
      return res.json(serializeProviderRow(row));
    } catch (err) {
      return res.status(500).json({ error: err.message });
    }
  },

  remindVat: async (req, res) => {
    try {
      const out = await sendProviderVatReminder(req.params.id);
      if (!out.ok) return res.status(out.code || 500).json({ error: out.error });
      return res.json({ success: true, emailed: out.emailed, missing: out.missing });
    } catch (err) {
      return res.status(500).json({ error: err.message });
    }
  },

  /** « Finalisez votre profil » : un prestataire (clic explicite, sans délai) ou tous les profils incomplets. */
  remindProfile: async (req, res) => {
    try {
      const out = await profileReminder.sendProfileReminder(req.params.id, { force: true });
      if (!out.ok) return res.status(out.code || 500).json({ error: out.error, complete: !!out.complete });
      return res.json({ success: true, emailed: true, missing: out.missing });
    } catch {
      return res.status(502).json({ error: 'Email could not be sent' });
    }
  },

  remindProfileBulk: async (_req, res) => {
    try {
      return res.json(await profileReminder.sendBulkProfileReminders());
    } catch {
      return res.status(500).json({ error: 'Server error' });
    }
  },

  updateVerified: async (req, res) => {
    try {
      // Accept boolean (what the admin UI sends), 0/1 numbers, and the string
      // forms ("1", "true", ...). The column is BOOLEAN/TINYINT(1), so we
      // normalise everything to 0 / 1 before writing.
      const raw = req.body?.is_verified;
      let is_verified;
      if (raw === undefined || raw === null) {
        is_verified = null;
      } else if (typeof raw === 'boolean') {
        is_verified = raw ? 1 : 0;
      } else if (typeof raw === 'number' && (raw === 0 || raw === 1)) {
        is_verified = raw;
      } else if (raw === '1' || raw === 'true') {
        is_verified = 1;
      } else if (raw === '0' || raw === 'false') {
        is_verified = 0;
      } else {
        return res.status(400).json({ error: 'is_verified must be a boolean (or 0/1)' });
      }
      const existing = await Provider.findById(req.params.id);
      if (!existing) return res.status(404).json({ error: 'Not found' });
      const row = await Provider.update(req.params.id, { is_verified });
      if (is_verified === 1 && !Number(existing.is_verified)) {
        notifyProfileReviewed(existing.id, 'verified').catch((e) => {
          console.warn('[Provider verified] notify failed:', e.message);
        });
      }
      return res.json(serializeProviderRow(row));
    } catch (err) {
      return res.status(500).json({ error: err.message });
    }
  },

    remove: async (req, res) => {
    try {
      const existing = await Provider.findById(req.params.id);
      if (!existing) return res.status(404).json({ error: 'Not found' });
      if (!canManageProvider(req.user, existing)) return res.status(403).json({ error: 'Forbidden' });
      await Provider.delete(req.params.id);
      return res.json({ success: true, id: req.params.id });
    } catch (err) {
      return res.status(500).json({ error: err.message });
    }
  },
};
