/** Billing fields of a client company, and the profile photo. */

const LIMITS = { company_name: 255, vat_number: 50, billing_address: 500 };

/** The company fields present in a request body, trimmed; an empty one clears the value. */
function companyPatch(body = {}) {
  const patch = {};
  for (const [field, max] of Object.entries(LIMITS)) {
    if (body[field] === undefined) continue;
    const value = String(body[field] || '').trim().slice(0, max);
    patch[field] = (field === 'vat_number' ? value.toUpperCase() : value) || null;
  }
  return patch;
}

/**
 * Seulement un fichier que nous avons stocké (/uploads/… ou /public/uploads/…, avec ou sans domaine, http ou https)
 * ou une adresse https. Les envois mobiles renvoient l'URL publique du serveur, parfois en http derrière le proxy.
 */
function isAllowedPhotoUrl(url) {
  if (typeof url !== 'string' || url.length > 500 || url.includes('..')) return false;
  if (/^(\/public)?\/uploads\/[\w.%/-]+$/.test(url)) return true;
  if (/^https?:\/\/[^\s"'<>/]+\/public\/uploads\/[\w.%-]+$/.test(url)) return true;
  return /^https:\/\/[^\s"'<>]+$/.test(url);
}

module.exports = { companyPatch, isAllowedPhotoUrl };
