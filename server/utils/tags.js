const MAX_TAGS_PER_PROVIDER = 30;
const MAX_INTERESTS = 20;
const MAX_LABEL = 40;

/** Texte → { label, slug } ou null. Sans accents ni casse pour le slug ; caractères de contrôle et < > retirés. */
function normalizeTag(raw) {
  const label = String(raw ?? '')
    .replace(/[\u0000-\u001f\u007f<>`]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^#+/, '')
    .slice(0, MAX_LABEL)
    .trim();
  if (label.length < 2) return null;
  const slug = label
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
  if (!slug) return null;
  return { label, slug };
}

/**
 * Clé de rapprochement : deux libellés qui ne diffèrent que par la casse, les accents, les espaces/tirets
 * ou un « s » final désignent le même tag ("Mariage", "mariages", "mariage-s", "Wedding planner", "weddingplanner").
 */
function tagMatchKey(raw) {
  const t = normalizeTag(typeof raw === 'object' && raw ? raw.label : raw);
  if (!t) return '';
  let k = t.slug.replace(/-/g, '');
  if (k.length > 3 && k.endsWith('s')) k = k.slice(0, -1);
  return k;
}

/** Liste brute → tags uniques (par slug), au plus `max`. */
function normalizeTagList(input, max = MAX_TAGS_PER_PROVIDER) {
  if (!Array.isArray(input)) return [];
  const seen = new Set();
  const out = [];
  for (const raw of input) {
    const t = normalizeTag(typeof raw === 'object' && raw ? raw.label : raw);
    if (!t || seen.has(t.slug)) continue;
    seen.add(t.slug);
    out.push(t);
    if (out.length >= max) break;
  }
  return out;
}

module.exports = { normalizeTag, normalizeTagList, tagMatchKey, MAX_TAGS_PER_PROVIDER, MAX_INTERESTS, MAX_LABEL };
