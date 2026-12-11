/**
 * Équipe d'un prestataire (provider_team_members).
 * On ne supprime jamais un membre : il est archivé (status = 'archived').
 *  - archived_reason = 'removed' : retiré à la main par le prestataire ;
 *  - archived_reason = 'solo'    : archivé automatiquement au passage en « Seul(e) »,
 *    puis restauré automatiquement si le prestataire repasse en « Équipe ».
 */
const { executeSQL } = require('../db/db');

const MAX_NAME = 120;
const MAX_ROLE = 120;
const MAX_PHOTO = 500;

class TeamError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

function cleanText(value, max) {
  if (value == null) return null;
  const s = String(value).trim().replace(/\s+/g, ' ');
  return s ? s.slice(0, max) : null;
}

function cleanPhoto(value) {
  const s = cleanText(value, MAX_PHOTO);
  if (!s) return null;
  // Uniquement des chemins d'upload internes ou des URLs http(s).
  if (s.startsWith('/') || /^https?:\/\//i.test(s)) return s;
  return null;
}

/** Valide le corps d'une création / modification. partial = modification. */
function sanitizeMemberPayload(body = {}, { partial = false } = {}) {
  const data = {};
  const has = (k) => Object.prototype.hasOwnProperty.call(body, k);
  if (!partial || has('full_name')) {
    const name = cleanText(body.full_name, MAX_NAME);
    if (!name) return { error: 'full_name is required' };
    data.full_name = name;
  }
  if (!partial || has('role')) data.role = cleanText(body.role, MAX_ROLE);
  if (!partial || has('photo_url')) data.photo_url = cleanPhoto(body.photo_url);
  if (has('sort_order')) {
    const n = parseInt(body.sort_order, 10);
    if (Number.isFinite(n) && n >= 0 && n <= 10000) data.sort_order = n;
  }
  return { data };
}

function rows(result) {
  return Array.isArray(result) ? result : result ? [result] : [];
}

async function getMember(id) {
  const r = rows(await executeSQL('SELECT * FROM provider_team_members WHERE id = ? LIMIT 1', [id]));
  return r[0] || null;
}

async function listMembers(providerId, { includeArchived = false } = {}) {
  const sql = includeArchived
    ? 'SELECT * FROM provider_team_members WHERE provider_id = ? ORDER BY status ASC, sort_order ASC, id ASC'
    : "SELECT * FROM provider_team_members WHERE provider_id = ? AND status = 'active' ORDER BY sort_order ASC, id ASC";
  return rows(await executeSQL(sql, [providerId]));
}

async function createMember(providerId, data) {
  let order = data.sort_order;
  if (order == null) {
    const r = rows(await executeSQL(
      'SELECT COALESCE(MAX(sort_order), -1) + 1 AS next_order FROM provider_team_members WHERE provider_id = ?',
      [providerId],
    ));
    order = Number(r[0]?.next_order) || 0;
  }
  const result = await executeSQL(
    'INSERT INTO provider_team_members (provider_id, full_name, role, photo_url, sort_order) VALUES (?, ?, ?, ?, ?)',
    [providerId, data.full_name, data.role ?? null, data.photo_url ?? null, order],
  );
  return getMember(result?.insertId);
}

const UPDATABLE = ['full_name', 'role', 'photo_url', 'sort_order'];

async function updateMember(id, data) {
  const cols = UPDATABLE.filter((c) => data[c] !== undefined);
  if (cols.length) {
    await executeSQL(
      `UPDATE provider_team_members SET ${cols.map((c) => `\`${c}\` = ?`).join(', ')} WHERE id = ?`,
      [...cols.map((c) => data[c]), id],
    );
  }
  return getMember(id);
}

async function archiveMember(id) {
  await executeSQL(
    "UPDATE provider_team_members SET status = 'archived', archived_reason = 'removed', archived_at = NOW() WHERE id = ?",
    [id],
  );
  return getMember(id);
}

async function restoreMember(id) {
  await executeSQL(
    "UPDATE provider_team_members SET status = 'active', archived_reason = NULL, archived_at = NULL WHERE id = ?",
    [id],
  );
  return getMember(id);
}

/** Passage Seul(e) ↔ Équipe : archive (sans supprimer) ou restaure les membres concernés. */
async function syncTeamWithStructure(providerId, structureType) {
  if (structureType === 'solo') {
    await executeSQL(
      "UPDATE provider_team_members SET status = 'archived', archived_reason = 'solo', archived_at = NOW() WHERE provider_id = ? AND status = 'active'",
      [providerId],
    );
  } else if (structureType === 'team') {
    await executeSQL(
      "UPDATE provider_team_members SET status = 'active', archived_reason = NULL, archived_at = NULL WHERE provider_id = ? AND status = 'archived' AND archived_reason = 'solo'",
      [providerId],
    );
  }
}

/** Photo de groupe de l'équipe (table provider_team_settings, distincte du profil). */
async function getTeamSettings(providerId) {
  const r = rows(await executeSQL(
    'SELECT group_photo_url FROM provider_team_settings WHERE provider_id = ? LIMIT 1',
    [providerId],
  ));
  return { group_photo_url: r[0]?.group_photo_url || '' };
}

async function setGroupPhoto(providerId, url) {
  const clean = cleanPhoto(url);
  await executeSQL(
    'INSERT INTO provider_team_settings (provider_id, group_photo_url) VALUES (?, ?) ON DUPLICATE KEY UPDATE group_photo_url = VALUES(group_photo_url)',
    [providerId, clean],
  );
  return getTeamSettings(providerId);
}

function serializeMember(row) {
  if (!row) return null;
  return {
    id: Number(row.id),
    provider_id: Number(row.provider_id),
    full_name: row.full_name,
    role: row.role || '',
    photo_url: row.photo_url || '',
    sort_order: Number(row.sort_order) || 0,
    status: row.status,
    archived_reason: row.archived_reason || null,
    archived_at: row.archived_at || null,
  };
}

module.exports = {
  TeamError,
  sanitizeMemberPayload,
  getMember,
  listMembers,
  createMember,
  updateMember,
  archiveMember,
  restoreMember,
  syncTeamWithStructure,
  getTeamSettings,
  setGroupPhoto,
  serializeMember,
};
