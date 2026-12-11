const { isAdmin, providerIdForUser } = require('../utils/entityAccess');
const team = require('../services/providerTeamService');

/**
 * Gestion d'équipe : réservée au prestataire propriétaire et à l'admin.
 * Un prestataire ne voit et ne modifie que les membres de SON profil.
 */
async function callerProviderId(req) {
  if (req.user?.role !== 'provider') return null;
  return providerIdForUser(req.user.id);
}

/** Profil ciblé : le sien pour un prestataire ; celui passé en paramètre pour un admin. */
async function targetProviderId(req, explicitId) {
  if (isAdmin(req.user)) {
    const n = parseInt(explicitId, 10);
    return Number.isFinite(n) && n > 0 ? n : null;
  }
  return callerProviderId(req);
}

/** Charge un membre et vérifie que l'appelant en est propriétaire (ou admin). */
async function loadOwnedMember(req, res) {
  const member = await team.getMember(req.params.id);
  if (!member) {
    res.status(404).json({ error: 'Not found' });
    return null;
  }
  if (isAdmin(req.user)) return member;
  const pid = await callerProviderId(req);
  if (pid == null || Number(member.provider_id) !== pid) {
    res.status(403).json({ error: 'Forbidden' });
    return null;
  }
  return member;
}

module.exports = {
  getSettings: async (req, res) => {
    try {
      const pid = await targetProviderId(req, req.query.provider_id);
      if (pid == null) return res.status(isAdmin(req.user) ? 400 : 403).json({ error: isAdmin(req.user) ? 'provider_id is required' : 'Forbidden' });
      return res.json(await team.getTeamSettings(pid));
    } catch (err) {
      return res.status(500).json({ error: err.message });
    }
  },

  /** Seule la photo de groupe est modifiable ; elle ne touche pas la photo de profil. */
  updateSettings: async (req, res) => {
    try {
      const pid = await targetProviderId(req, req.body?.provider_id);
      if (pid == null) return res.status(isAdmin(req.user) ? 400 : 403).json({ error: isAdmin(req.user) ? 'provider_id is required' : 'Forbidden' });
      return res.json(await team.setGroupPhoto(pid, req.body?.group_photo_url));
    } catch (err) {
      return res.status(500).json({ error: err.message });
    }
  },

  list: async (req, res) => {
    try {
      const pid = await targetProviderId(req, req.query.provider_id);
      if (pid == null) return res.status(isAdmin(req.user) ? 400 : 403).json({ error: isAdmin(req.user) ? 'provider_id is required' : 'Forbidden' });
      const includeArchived = req.query.include_archived === '1' || req.query.include_archived === 'true';
      const rows = await team.listMembers(pid, { includeArchived });
      return res.json(rows.map(team.serializeMember));
    } catch (err) {
      return res.status(500).json({ error: err.message });
    }
  },

  create: async (req, res) => {
    try {
      const pid = await targetProviderId(req, req.body?.provider_id);
      if (pid == null) return res.status(isAdmin(req.user) ? 400 : 403).json({ error: isAdmin(req.user) ? 'provider_id is required' : 'Forbidden' });
      const parsed = team.sanitizeMemberPayload(req.body);
      if (parsed.error) return res.status(400).json({ error: parsed.error });
      const row = await team.createMember(pid, parsed.data);
      return res.status(201).json(team.serializeMember(row));
    } catch (err) {
      return res.status(500).json({ error: err.message });
    }
  },

  update: async (req, res) => {
    try {
      const member = await loadOwnedMember(req, res);
      if (!member) return;
      const parsed = team.sanitizeMemberPayload(req.body, { partial: true });
      if (parsed.error) return res.status(400).json({ error: parsed.error });
      const row = await team.updateMember(member.id, parsed.data);
      return res.json(team.serializeMember(row));
    } catch (err) {
      return res.status(500).json({ error: err.message });
    }
  },

  /** Pas de suppression définitive : le membre est archivé. */
  archive: async (req, res) => {
    try {
      const member = await loadOwnedMember(req, res);
      if (!member) return;
      const row = await team.archiveMember(member.id);
      return res.json(team.serializeMember(row));
    } catch (err) {
      return res.status(500).json({ error: err.message });
    }
  },

  restore: async (req, res) => {
    try {
      const member = await loadOwnedMember(req, res);
      if (!member) return;
      const row = await team.restoreMember(member.id);
      return res.json(team.serializeMember(row));
    } catch (err) {
      return res.status(500).json({ error: err.message });
    }
  },
};
