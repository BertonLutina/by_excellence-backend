const { executeSQL } = require('../db/db');
const { isAdmin, providerIdForUser } = require('../utils/entityAccess');
const { normalizeTagList, normalizeTag, tagMatchKey, MAX_TAGS_PER_PROVIDER, MAX_INTERESTS } = require('../utils/tags');
const { presetTagsFor, allPresetTags, PROFESSION_TAGS, GENERAL_TAGS } = require('../constants/presetTags');

const rows = (r) => (Array.isArray(r) ? r : []);

/**
 * Renvoie les tags (id, slug, label) pour la liste demandée, SANS jamais recréer un tag qui existe déjà :
 * un libellé qui ne diffère d'un tag existant que par la casse, les accents, les tirets ou un « s » final
 * reprend le tag existant (avec son libellé d'origine). Seuls les vrais nouveaux tags sont insérés.
 */
async function upsertTags(list, presetLabels = new Set()) {
  if (!list.length) return [];
  const existing = new Map(); // clé de rapprochement -> ligne
  const known = rows(await executeSQL('SELECT id, slug, label FROM tags LIMIT 20000'));
  for (const r of known) {
    const k = tagMatchKey(r.label);
    if (k && !existing.has(k)) existing.set(k, r);
  }

  const result = []; // dans l'ordre demandé, sans doublon
  const seenIds = new Set();
  const toCreate = [];
  const slots = [];
  for (const t of list) {
    const k = tagMatchKey(t.label);
    const hit = existing.get(k);
    if (hit) { slots.push({ row: hit }); continue; }
    // Deux libellés proches dans la même demande : on ne crée qu'un seul tag.
    const pending = toCreate.find((c) => tagMatchKey(c.label) === k);
    if (pending) { slots.push({ pending }); continue; }
    toCreate.push(t);
    slots.push({ pending: t });
  }

  let created = [];
  if (toCreate.length) {
    for (const t of toCreate) {
      await executeSQL('INSERT IGNORE INTO tags (slug, label, is_preset) VALUES (?, ?, ?)', [t.slug, t.label, presetLabels.has(t.label) ? 1 : 0]);
    }
    const slugs = toCreate.map((t) => t.slug);
    created = rows(await executeSQL(`SELECT id, slug, label FROM tags WHERE slug IN (${slugs.map(() => '?').join(',')})`, slugs));
  }
  const bySlug = new Map(created.map((r) => [r.slug, r]));
  for (const slot of slots) {
    const row = slot.row || bySlug.get(slot.pending.slug);
    if (row && !seenIds.has(row.id)) { seenIds.add(row.id); result.push(row); }
  }
  return result;
}

async function tagsOfProviders(ids) {
  const clean = [...new Set(ids.map(Number).filter((n) => Number.isInteger(n) && n > 0))];
  if (!clean.length) return new Map();
  const found = rows(await executeSQL(
    `SELECT pt.provider_id, t.slug, t.label FROM provider_tags pt JOIN tags t ON t.id = pt.tag_id
      WHERE pt.provider_id IN (${clean.map(() => '?').join(',')}) ORDER BY t.label`,
    clean,
  ));
  const map = new Map();
  for (const r of found) {
    const k = Number(r.provider_id);
    if (!map.has(k)) map.set(k, []);
    map.get(k).push({ slug: r.slug, label: r.label });
  }
  return map;
}

/** Ajoute `tags` à des lignes de prestataires (une seule requête). Tolère l'absence de table. */
async function attachTags(providers) {
  const list = Array.isArray(providers) ? providers : [];
  try {
    const map = await tagsOfProviders(list.map((p) => p?.id));
    return list.map((p) => (p ? { ...p, tags: map.get(Number(p.id)) || [] } : p));
  } catch {
    return list.map((p) => (p ? { ...p, tags: [] } : p));
  }
}

const idOf = (v) => { const n = Number(v); return Number.isInteger(n) && n > 0 ? n : null; };

module.exports = {
  _upsertTags: upsertTags,
  attachTags,
  tagsOfProviders,

  /** Suggestions publiques : tags du métier + généraux, plus les tags les plus utilisés qui contiennent `q`. */
  suggest: async (req, res) => {
    try {
      const profession = String(req.query.profession || '').slice(0, 150);
      const q = String(req.query.q || '').trim().slice(0, 40);
      const mk = tagMatchKey(q);
      let items = profession ? presetTagsFor(profession) : allPresetTags();
      if (mk) items = items.filter((l) => tagMatchKey(l).includes(mk));
      let popular = [];
      try {
        const all = rows(await executeSQL(
          `SELECT t.label, COUNT(pt.provider_id) AS n FROM tags t LEFT JOIN provider_tags pt ON pt.tag_id = t.id
            GROUP BY t.id ORDER BY n DESC, t.label LIMIT 5000`,
        ));
        popular = all.map((r) => r.label).filter((l) => !mk || tagMatchKey(l).includes(mk));
      } catch { /* table pas encore créée */ }
      // `exact` : le tag qui existe déjà et correspond à ce qui est tapé (casse, accents, pluriel) — à réutiliser, pas à recréer.
      const exact = mk ? [...popular, ...items].find((l) => tagMatchKey(l) === mk) || null : null;
      const merged = [...new Set([...(exact ? [exact] : []), ...popular.slice(0, 20), ...items])].slice(0, 40);
      return res.json({ items: merged, exact });
    } catch {
      return res.status(500).json({ error: 'Server error' });
    }
  },

  /** Catalogue complet par métier (inscription : choix du type de prestation). */
  presets: (_req, res) => res.json({
    general: GENERAL_TAGS,
    professions: PROFESSION_TAGS.map((p) => ({ key: p.key, label: p.label, tags: p.tags })),
  }),

  forProvider: async (req, res) => {
    try {
      const id = Number(req.params.providerId);
      if (!Number.isInteger(id) || id < 1) return res.status(400).json({ error: 'Invalid provider' });
      const map = await tagsOfProviders([id]);
      return res.json({ items: map.get(id) || [] });
    } catch {
      return res.status(500).json({ error: 'Server error' });
    }
  },

  /** Remplace les tags du prestataire connecté (ou, pour un admin, de `provider_id`). */
  setProviderTags: async (req, res) => {
    try {
      let pid = await providerIdForUser(req.user?.id);
      if (isAdmin(req.user) && req.body?.provider_id != null) pid = Number(req.body.provider_id);
      if (!Number.isInteger(pid) || pid < 1) return res.status(403).json({ error: 'Forbidden' });
      if (req.body?.tags != null && !Array.isArray(req.body.tags)) return res.status(400).json({ error: 'tags must be an array' });
      const list = normalizeTagList(req.body?.tags, MAX_TAGS_PER_PROVIDER);
      const presets = new Set(allPresetTags());
      const saved = await upsertTags(list, presets);
      await executeSQL('DELETE FROM provider_tags WHERE provider_id = ?', [pid]);
      for (const t of saved) {
        await executeSQL('INSERT IGNORE INTO provider_tags (provider_id, tag_id) VALUES (?, ?)', [pid, t.id]);
      }
      return res.json({ items: saved.map((t) => ({ slug: t.slug, label: t.label })) });
    } catch {
      return res.status(500).json({ error: 'Server error' });
    }
  },

  /** Admin : tous les tags avec leur usage (prestataires / centres d'intérêt). */
  adminList: async (_req, res) => {
    try {
      const items = rows(await executeSQL(
        `SELECT t.id, t.slug, t.label, t.is_preset, t.created_at,
                (SELECT COUNT(*) FROM provider_tags pt WHERE pt.tag_id = t.id) AS providers_count,
                (SELECT COUNT(*) FROM user_interests ui WHERE ui.tag_id = t.id) AS interests_count
           FROM tags t ORDER BY t.label LIMIT 5000`,
      ));
      return res.json({ items });
    } catch {
      return res.status(500).json({ error: 'Server error' });
    }
  },

  /** Admin : ajoute un tag (réutilise l'existant s'il ne diffère que par la casse, les accents ou le pluriel). */
  adminCreate: async (req, res) => {
    try {
      const t = normalizeTag(req.body?.label);
      if (!t) return res.status(400).json({ error: 'Invalid tag' });
      const known = rows(await executeSQL('SELECT id, slug, label FROM tags LIMIT 20000'));
      const k = tagMatchKey(t.label);
      const dup = known.find((r) => tagMatchKey(r.label) === k);
      if (dup) return res.status(409).json({ error: 'Tag already exists', existing: dup.label });
      await executeSQL('INSERT INTO tags (slug, label, is_preset) VALUES (?, ?, 0)', [t.slug, t.label]);
      const [row] = rows(await executeSQL('SELECT id, slug, label FROM tags WHERE slug = ?', [t.slug]));
      return res.status(201).json(row || t);
    } catch {
      return res.status(500).json({ error: 'Server error' });
    }
  },

  /** Admin : renomme un tag (refusé s'il devient le même qu'un autre tag). */
  adminRename: async (req, res) => {
    try {
      const id = idOf(req.params.id);
      const t = normalizeTag(req.body?.label);
      if (!id || !t) return res.status(400).json({ error: 'Invalid tag' });
      const known = rows(await executeSQL('SELECT id, slug, label FROM tags LIMIT 20000'));
      if (!known.some((r) => Number(r.id) === id)) return res.status(404).json({ error: 'Not found' });
      const k = tagMatchKey(t.label);
      const dup = known.find((r) => Number(r.id) !== id && tagMatchKey(r.label) === k);
      if (dup) return res.status(409).json({ error: 'Tag already exists', existing: dup.label });
      await executeSQL('UPDATE tags SET label = ?, slug = ? WHERE id = ?', [t.label, t.slug, id]);
      return res.json({ id, slug: t.slug, label: t.label });
    } catch {
      return res.status(500).json({ error: 'Server error' });
    }
  },

  /** Admin : supprime un tag ; il disparaît des profils et des centres d'intérêt (suppression en cascade). */
  adminRemove: async (req, res) => {
    try {
      const id = idOf(req.params.id);
      if (!id) return res.status(400).json({ error: 'Invalid tag' });
      const r = await executeSQL('DELETE FROM tags WHERE id = ?', [id]);
      if (r && r.affectedRows === 0) return res.status(404).json({ error: 'Not found' });
      return res.json({ success: true });
    } catch {
      return res.status(500).json({ error: 'Server error' });
    }
  },

  /** Centres d'intérêt (types de prestation voulus) de l'utilisateur connecté. */
  getInterests: async (req, res) => {
    try {
      const found = rows(await executeSQL(
        'SELECT t.slug, t.label FROM user_interests ui JOIN tags t ON t.id = ui.tag_id WHERE ui.user_id = ? ORDER BY t.label',
        [req.user.id],
      ));
      return res.json({ items: found });
    } catch {
      return res.status(500).json({ error: 'Server error' });
    }
  },

  setInterests: async (req, res) => {
    try {
      if (!Array.isArray(req.body?.tags)) return res.status(400).json({ error: 'tags must be an array' });
      const list = normalizeTagList(req.body.tags, MAX_INTERESTS);
      const saved = await upsertTags(list, new Set(allPresetTags()));
      await executeSQL('DELETE FROM user_interests WHERE user_id = ?', [req.user.id]);
      for (const t of saved) {
        await executeSQL('INSERT IGNORE INTO user_interests (user_id, tag_id) VALUES (?, ?)', [req.user.id, t.id]);
      }
      return res.json({ items: saved.map((t) => ({ slug: t.slug, label: t.label })) });
    } catch {
      return res.status(500).json({ error: 'Server error' });
    }
  },
};
