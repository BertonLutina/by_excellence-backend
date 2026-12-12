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

/** Only a file we stored: a local upload or an https address. */
function isAllowedPhotoUrl(url) {
  return /^(\/uploads\/[\w./-]+|https:\/\/[^\s"'<>]+)$/.test(url) && !url.includes('..') && url.length <= 500;
}

module.exports = { companyPatch, isAllowedPhotoUrl };
