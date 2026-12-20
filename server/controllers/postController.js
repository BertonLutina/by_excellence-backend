const ProviderPost = require('../models/ProviderPost');
const { isAdmin, providerIdForUser, pickFields } = require('../utils/entityAccess');

const KINDS = ['photo', 'video'];
const STATUSES = ['published', 'hidden'];
const OWNER_EDITABLE = ['title', 'caption', 'event_label', 'pinned', 'status', 'thumb_url'];

const clean = (v, max) => (v == null ? null : String(v).trim().slice(0, max));

/** Média : fichier téléversé (/uploads/…) ou lien https. Jamais javascript:, data: ni http en clair. */
function isSafeMediaUrl(url) {
  if (typeof url !== 'string') return false;
  const t = url.trim();
  if (!t || t.length > 2000) return false;
  return t.startsWith('/') && !t.startsWith('//') ? true : /^https:\/\//i.test(t);
}

const publicPost = (r) => ({
  id: r.id,
  provider_id: r.provider_id,
  kind: r.kind,
  media_url: r.media_url,
  thumb_url: r.thumb_url,
  title: r.title,
  caption: r.caption,
  event_label: r.event_label,
  pinned: !!r.pinned,
  like_count: Number(r.like_count) || 0,
  comment_count: Number(r.comment_count) || 0,
  liked: !!Number(r.liked),
  created_at: r.created_at,
  provider: {
    id: r.provider_id,
    name: r.provider_name,
    profession: r.provider_profession,
    city: r.provider_city,
    photo_url: r.provider_photo_url,
    verified: !!r.provider_verified,
    rating: r.provider_rating != null ? Number(r.provider_rating) : null,
    review_count: Number(r.provider_review_count) || 0,
    price_from: r.provider_price_from != null ? Number(r.provider_price_from) : null,
    category_id: r.provider_category_id,
  },
});

const fail = (res, err) => res.status(500).json({ error: err.message });

/** Propriétaire du post (prestataire) ou administrateur. */
async function canManagePost(user, post) {
  if (isAdmin(user)) return true;
  if (user?.role !== 'provider') return false;
  const pid = await providerIdForUser(user.id);
  return pid != null && Number(post.provider_id) === pid;
}

/** Un post masqué n'est visible que par son propriétaire et les admins. */
async function visiblePost(req, res) {
  const post = await ProviderPost.findById(req.params.id);
  if (!post) { res.status(404).json({ error: 'Post not found' }); return null; }
  if (post.status !== 'published' && !(await canManagePost(req.user, post))) {
    res.status(404).json({ error: 'Post not found' });
    return null;
  }
  return post;
}

exports.feed = async (req, res) => {
  try {
    const list = await ProviderPost.feed({
      userId: req.user?.id ?? null,
      limit: req.query.limit,
      beforeId: req.query.before,
      categoryId: req.query.category_id,
    });
    const items = list.map(publicPost);
    res.json({ items, next_before: items.length ? items[items.length - 1].id : null });
  } catch (err) { fail(res, err); }
};

exports.byProvider = async (req, res) => {
  try {
    const pid = Number(req.params.providerId);
    if (!Number.isInteger(pid) || pid < 1) return res.status(400).json({ error: 'Invalid provider id' });
    const ownPid = req.user?.role === 'provider' ? await providerIdForUser(req.user.id) : null;
    const includeHidden = isAdmin(req.user) || ownPid === pid;
    const list = await ProviderPost.byProvider(pid, { userId: req.user?.id ?? null, includeHidden });
    res.json({ items: list.map(publicPost) });
  } catch (err) { fail(res, err); }
};

exports.create = async (req, res) => {
  try {
    // Le prestataire vient du jeton, jamais du corps de la requête.
    const providerId = await providerIdForUser(req.user.id);
    if (providerId == null) return res.status(403).json({ error: 'Provider profile required' });
    const b = req.body || {};
    const kind = KINDS.includes(b.kind) ? b.kind : 'photo';
    const title = clean(b.title, 150);
    if (!title) return res.status(400).json({ error: 'title is required' });
    if (!isSafeMediaUrl(b.media_url)) return res.status(400).json({ error: 'media_url must be an uploaded file or an https link' });
    if (b.thumb_url && !isSafeMediaUrl(b.thumb_url)) return res.status(400).json({ error: 'Invalid thumb_url' });
    const post = await ProviderPost.create({
      provider_id: providerId,
      kind,
      media_url: b.media_url.trim(),
      thumb_url: b.thumb_url ? b.thumb_url.trim() : null,
      title,
      caption: clean(b.caption, 1000),
      event_label: clean(b.event_label, 150),
    });
    res.status(201).json(post);
  } catch (err) { fail(res, err); }
};

exports.update = async (req, res) => {
  try {
    const post = await ProviderPost.findById(req.params.id);
    if (!post) return res.status(404).json({ error: 'Post not found' });
    if (!(await canManagePost(req.user, post))) return res.status(403).json({ error: 'Forbidden' });
    const [fields] = pickFields(req.body, OWNER_EDITABLE);
    if ('title' in fields) { fields.title = clean(fields.title, 150); if (!fields.title) return res.status(400).json({ error: 'title is required' }); }
    if ('caption' in fields) fields.caption = clean(fields.caption, 1000);
    if ('event_label' in fields) fields.event_label = clean(fields.event_label, 150);
    if ('pinned' in fields) fields.pinned = fields.pinned ? 1 : 0;
    if ('status' in fields && !STATUSES.includes(fields.status)) return res.status(400).json({ error: 'Invalid status' });
    if (fields.thumb_url && !isSafeMediaUrl(fields.thumb_url)) return res.status(400).json({ error: 'Invalid thumb_url' });
    res.json(await ProviderPost.update(post.id, fields));
  } catch (err) { fail(res, err); }
};

exports.remove = async (req, res) => {
  try {
    const post = await ProviderPost.findById(req.params.id);
    if (!post) return res.status(404).json({ error: 'Post not found' });
    if (!(await canManagePost(req.user, post))) return res.status(403).json({ error: 'Forbidden' });
    res.json(await ProviderPost.remove(post.id));
  } catch (err) { fail(res, err); }
};

exports.like = async (req, res) => {
  try {
    const post = await visiblePost(req, res);
    if (!post) return;
    const fresh = await ProviderPost.like(post.id, req.user.id);
    res.json({ liked: true, like_count: Number(fresh.like_count) });
  } catch (err) { fail(res, err); }
};

exports.unlike = async (req, res) => {
  try {
    const post = await visiblePost(req, res);
    if (!post) return;
    const fresh = await ProviderPost.unlike(post.id, req.user.id);
    res.json({ liked: false, like_count: Number(fresh.like_count) });
  } catch (err) { fail(res, err); }
};

exports.comments = async (req, res) => {
  try {
    const post = await visiblePost(req, res);
    if (!post) return;
    const items = await ProviderPost.comments(post.id, { limit: req.query.limit, beforeId: req.query.before });
    res.json({ items });
  } catch (err) { fail(res, err); }
};

exports.addComment = async (req, res) => {
  try {
    const post = await visiblePost(req, res);
    if (!post) return;
    const body = clean(req.body?.body, 500);
    if (!body) return res.status(400).json({ error: 'body is required' });
    res.status(201).json(await ProviderPost.addComment(post.id, req.user.id, body));
  } catch (err) { fail(res, err); }
};

/** L'auteur, le prestataire propriétaire du post et les admins peuvent supprimer un commentaire. */
exports.removeComment = async (req, res) => {
  try {
    const comment = await ProviderPost.findComment(req.params.commentId);
    if (!comment) return res.status(404).json({ error: 'Comment not found' });
    const post = await ProviderPost.findById(comment.post_id);
    const mine = Number(comment.user_id) === Number(req.user.id);
    if (!mine && !(post && (await canManagePost(req.user, post)))) return res.status(403).json({ error: 'Forbidden' });
    await ProviderPost.removeComment(comment.id, comment.post_id);
    res.json({ id: comment.id });
  } catch (err) { fail(res, err); }
};

exports._isSafeMediaUrl = isSafeMediaUrl;
