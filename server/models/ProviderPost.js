/* eslint-disable prettier/prettier */
const { executeSQL } = require('../db/db');
const { clampLimit } = require('../utils/sqlQueryGuards');

/**
 * Posts du fil de réalisations (photos / films des prestataires).
 * Toutes les valeurs passent par des paramètres ; seuls des entiers bornés sont interpolés (LIMIT).
 */
const rows = (r) => (Array.isArray(r) ? r : r ? [r] : []);

// Jointure prestataire commune : seuls les prestataires actifs sont visibles publiquement.
const FEED_SELECT = `
  SELECT p.id, p.provider_id, p.kind, p.media_url, p.thumb_url, p.title, p.caption, p.event_label,
         p.pinned, p.like_count, p.comment_count, p.created_at,
         COALESCE(NULLIF(TRIM(pr.company_name), ''), pr.display_name) AS provider_name, pr.profession AS provider_profession, pr.city AS provider_city,
         pr.photo_url AS provider_photo_url, pr.is_verified AS provider_verified,
         pr.rating AS provider_rating, pr.review_count AS provider_review_count, pr.price_from AS provider_price_from,
         pr.category_id AS provider_category_id,
         EXISTS(SELECT 1 FROM post_likes l WHERE l.post_id = p.id AND l.user_id = ?) AS liked
  FROM provider_posts p
  JOIN providers pr ON pr.id = p.provider_id`;

const ProviderPost = {
  async feed({ userId = null, limit = 20, beforeId = null, categoryId = null } = {}) {
    const where = ["p.status = 'published'", "pr.status = 'active'"];
    const params = [userId ?? 0];
    if (beforeId != null) { where.push('p.id < ?'); params.push(Number(beforeId)); }
    if (categoryId != null) { where.push('pr.category_id = ?'); params.push(Number(categoryId)); }
    const sql = `${FEED_SELECT} WHERE ${where.join(' AND ')} ORDER BY p.id DESC LIMIT ${clampLimit(limit, 20, 50)}`;
    return rows(await executeSQL(sql, params));
  },

  async byProvider(providerId, { userId = null, limit = 60, includeHidden = false } = {}) {
    const where = ['p.provider_id = ?'];
    if (!includeHidden) where.push("p.status = 'published'", "pr.status = 'active'");
    const sql = `${FEED_SELECT} WHERE ${where.join(' AND ')} ORDER BY p.pinned DESC, p.id DESC LIMIT ${clampLimit(limit, 60, 200)}`;
    return rows(await executeSQL(sql, [userId ?? 0, providerId]));
  },

  async findById(id) {
    const r = rows(await executeSQL('SELECT * FROM provider_posts WHERE id = ? LIMIT 1', [id]));
    return r[0] || null;
  },

  async create({ provider_id, kind, media_url, thumb_url, title, caption, event_label }) {
    const res = await executeSQL(
      'INSERT INTO provider_posts (provider_id, kind, media_url, thumb_url, title, caption, event_label) VALUES (?, ?, ?, ?, ?, ?, ?)',
      [provider_id, kind, media_url, thumb_url ?? null, title, caption ?? null, event_label ?? null]
    );
    const id = res?.insertId ?? rows(res)[0]?.insertId;
    return ProviderPost.findById(id);
  },

  async update(id, fields) {
    const keys = Object.keys(fields);
    if (!keys.length) return ProviderPost.findById(id);
    // Les clés viennent d'une liste blanche du contrôleur, jamais du client.
    const sets = keys.map((k) => `\`${k}\` = ?`).join(', ');
    await executeSQL(`UPDATE provider_posts SET ${sets} WHERE id = ?`, [...keys.map((k) => fields[k]), id]);
    return ProviderPost.findById(id);
  },

  async remove(id) {
    await executeSQL('DELETE FROM provider_posts WHERE id = ?', [id]);
    return { id };
  },

  async like(postId, userId) {
    await executeSQL('INSERT IGNORE INTO post_likes (post_id, user_id) VALUES (?, ?)', [postId, userId]);
    return ProviderPost.recount(postId);
  },

  async unlike(postId, userId) {
    await executeSQL('DELETE FROM post_likes WHERE post_id = ? AND user_id = ?', [postId, userId]);
    return ProviderPost.recount(postId);
  },

  /** Compteurs recalculés depuis les lignes : jamais d'incrément aveugle. */
  async recount(postId) {
    await executeSQL(
      `UPDATE provider_posts SET
         like_count = (SELECT COUNT(*) FROM post_likes WHERE post_id = ?),
         comment_count = (SELECT COUNT(*) FROM post_comments WHERE post_id = ?)
       WHERE id = ?`,
      [postId, postId, postId]
    );
    return ProviderPost.findById(postId);
  },

  async comments(postId, { limit = 50, beforeId = null } = {}) {
    const params = [postId];
    let cursor = '';
    if (beforeId != null) { cursor = 'AND c.id < ?'; params.push(Number(beforeId)); }
    return rows(await executeSQL(
      `SELECT c.id, c.post_id, c.user_id, c.body, c.created_at, u.full_name AS author_name
       FROM post_comments c JOIN users u ON u.id = c.user_id
       WHERE c.post_id = ? ${cursor} ORDER BY c.id DESC LIMIT ${clampLimit(limit, 50, 100)}`,
      params
    ));
  },

  async addComment(postId, userId, body) {
    const res = await executeSQL('INSERT INTO post_comments (post_id, user_id, body) VALUES (?, ?, ?)', [postId, userId, body]);
    await ProviderPost.recount(postId);
    const id = res?.insertId ?? rows(res)[0]?.insertId;
    return rows(await executeSQL(
      'SELECT c.id, c.post_id, c.user_id, c.body, c.created_at, u.full_name AS author_name FROM post_comments c JOIN users u ON u.id = c.user_id WHERE c.id = ?',
      [id]
    ))[0] || null;
  },

  async findComment(commentId) {
    return rows(await executeSQL('SELECT * FROM post_comments WHERE id = ? LIMIT 1', [commentId]))[0] || null;
  },

  async removeComment(commentId, postId) {
    await executeSQL('DELETE FROM post_comments WHERE id = ?', [commentId]);
    return ProviderPost.recount(postId);
  },
};

module.exports = ProviderPost;
