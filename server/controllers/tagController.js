const { executeSQL } = require('../db/db');
const { isAdmin, providerIdForUser } = require('../utils/entityAccess');
const { normalizeTagList, normalizeTag, MAX_TAGS_PER_PROVIDER, MAX_INTERESTS } = require('../utils/tags');
const { presetTagsFor, allPresetTags, PROFESSION_TAGS, GENERAL_TAGS } = require('../constants/presetTags');

const rows = (r) => (Array.isArray(r) ? r : []);

/** Crée les tags manquants (INSERT IGNORE sur le slug unique) et renvoie leurs ids. */
async function upsertTags(list, presetLabels = new Set()) {
  if (!list.length) return [];
  for (const t of list) {
    await executeSQL('INSERT IGNORE INTO tags (slug, label, is_preset) VALUES (?, ?, ?)', [t.slug, t.label, presetLabels.has(t.label) ? 1 : 0]);
  }
  const slugs = list.map((t) => t.slug);
  const found = rows(await executeSQL(`SELECT id, slug, label FROM tags WHERE slug IN (${slugs.map(() => '?').join(',')})`, slugs));
  return found;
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

module.exports = {
  attachTags,
  tagsOfProviders,

  /** Suggestions publiques : tags du métier + généraux, plus les tags les plus utilisés qui contiennent `q`. */
  suggest: async (req, res) => {
    try {
      const profession = String(req.query.profession || '').slice(0, 150);
      const q = String(req.query.q || '').trim().slice(0, 40);
      const norm = normalizeTag(q)?.slug || '';
      let items = profession ? presetTagsFor(profession) : allPresetTags();
      if (norm) items = items.filter((l) => (normalizeTag(l)?.slug || '').includes(norm));
      let popular = [];
      try {
        popular = rows(await executeSQL(
          `SELECT t.label, COUNT(pt.provider_id) AS n FROM tags t JOIN provider_tags pt ON pt.tag_id = t.id
            ${norm ? 'WHERE t.slug LIKE ?' : ''} GROUP BY t.id ORDER BY n DESC, t.label LIMIT 20`,
          norm ? [`%${norm}%`] : [],
        )).map((r) => r.label);
      } catch { /* table pas encore créée */ }
      const merged = [...new Set([...items, ...popular])].slice(0, 40);
      return res.json({ items: merged });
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
