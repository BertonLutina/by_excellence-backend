const { coercePortfolioImages, bindJsonDocument, PortfolioImagesParseError } = require('./portfolioImages');

const MAX_REELS_PER_PLATFORM = 4;
const MAX_URL_LENGTH = 2000;
const PLATFORMS = ['instagram', 'tiktok', 'facebook'];

const EMPTY_SOCIAL_REELS = Object.freeze({
  instagram: [],
  tiktok: [],
  facebook: [],
});

function emptySocialReels() {
  return {
    instagram: [],
    tiktok: [],
    facebook: [],
  };
}

/**
 * VARCHAR(255) / TINYTEXT fit one reel URL and reject the rest.
 * JSON and MariaDB's LONGTEXT alias already hold eight per platform.
 */
function socialReelsStorageNeedsJson(columnType) {
  if (!columnType) return false;
  const type = String(columnType).toLowerCase().trim();
  if (type === 'json' || type.startsWith('json')) return false;
  if (type === 'longtext' || type === 'mediumtext') return false;
  return true;
}

function normalizeReelUrl(raw) {
  const text = String(raw || '').trim();
  if (!text) return null;
  const withScheme = /^https?:\/\//i.test(text) ? text : `https://${text}`;
  let parsed;
  try {
    parsed = new URL(withScheme);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
  const href = parsed.href.slice(0, MAX_URL_LENGTH);
  return href;
}

/**
 * Reel links only. Profile pages, Instagram posts, Facebook videos and
 * LinkedIn posts (which carry comments) are rejected.
 */
function isReelUrl(platform, href) {
  let url;
  try {
    url = new URL(href);
  } catch {
    return false;
  }
  const host = url.hostname.replace(/^www\./, '').toLowerCase();
  const path = url.pathname;
  if (platform === 'instagram') {
    return host === 'instagram.com' && /\/reel\/[^/]+/i.test(path);
  }
  if (platform === 'tiktok') {
    if (host === 'vm.tiktok.com' || host === 'vt.tiktok.com') return path.length > 1;
    return host.endsWith('tiktok.com') && /\/video\/\d+/.test(path);
  }
  if (platform === 'facebook') {
    return (host === 'facebook.com' || host.endsWith('.facebook.com'))
      && (/\/reel\/\d+/i.test(path) || /\/share\/r\/[^/]+/i.test(path));
  }
  return false;
}

function coerceUrlList(platform, value) {
  if (value == null) return [];
  const parsed = Array.isArray(value) ? value : coercePortfolioImages(value);
  if (!Array.isArray(parsed)) return [];
  const out = [];
  const seen = new Set();
  for (const item of parsed) {
    const url = normalizeReelUrl(item);
    if (!url || !isReelUrl(platform, url) || seen.has(url)) continue;
    seen.add(url);
    out.push(url);
    if (out.length >= MAX_REELS_PER_PLATFORM) break;
  }
  return out;
}

function coerceSocialReels(value) {
  if (value === undefined) return undefined;
  if (value === null || value === '') return emptySocialReels();

  let parsed = value;
  if (typeof value === 'string') {
    try {
      parsed = JSON.parse(value);
    } catch {
      return emptySocialReels();
    }
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return emptySocialReels();
  }

  const out = emptySocialReels();
  for (const platform of PLATFORMS) {
    out[platform] = coerceUrlList(platform, parsed[platform]);
  }
  return out;
}

/**
 * Reel URLs are kept even when the matching profile link is empty,
 * so TikTok and Facebook reels can be saved from the form.
 * Non-reel links are dropped by coerceSocialReels.
 */
function filterSocialReelsByProfileLinks(reels) {
  return coerceSocialReels(reels) || emptySocialReels();
}

function bindSocialReels(value) {
  const normalized = coerceSocialReels(value);
  if (normalized === undefined) return undefined;
  return bindJsonDocument(normalized);
}

function parseStoredSocialReels(value) {
  return coerceSocialReels(value === undefined ? null : value) || emptySocialReels();
}

module.exports = {
  MAX_REELS_PER_PLATFORM,
  MAX_URL_LENGTH,
  PLATFORMS,
  socialReelsStorageNeedsJson,
  EMPTY_SOCIAL_REELS,
  emptySocialReels,
  normalizeReelUrl,
  isReelUrl,
  coerceSocialReels,
  filterSocialReelsByProfileLinks,
  bindSocialReels,
  parseStoredSocialReels,
  SocialReelsParseError: PortfolioImagesParseError,
};
