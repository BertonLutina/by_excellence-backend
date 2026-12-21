'use strict';

/**
 * Compte bancaire d'un prestataire, selon le pays du compte.
 *  - Pays IBAN : longueur exacte du pays + clé de contrôle (mod 97) — registre SWIFT, dont les pays d'Afrique
 *    qui l'ont adopté (zones UEMOA/CEMAC, Maghreb…).
 *  - Autres pays : numéro de compte local. Règle précise connue pour le Nigeria (NUBAN, 10 chiffres),
 *    sinon 6 à 34 caractères alphanumériques.
 * On stocke toujours le numéro sans espaces, en majuscules, et le pays en code ISO à 2 lettres.
 */

const IBAN_LENGTHS = {
  AD: 24, AE: 23, AL: 28, AT: 20, AZ: 28, BA: 20, BE: 16, BG: 22, BH: 22, BR: 29, BY: 28, CH: 21, CR: 22, CY: 28,
  CZ: 24, DE: 22, DK: 18, DO: 28, EE: 20, ES: 24, FI: 18, FO: 18, FR: 27, GB: 22, GE: 22, GI: 23, GL: 18, GR: 27,
  GT: 28, HR: 21, HU: 28, IE: 22, IL: 23, IQ: 23, IS: 26, IT: 27, JO: 30, KW: 30, KZ: 20, LB: 28, LC: 32, LI: 21,
  LT: 20, LU: 20, LV: 21, MC: 27, MD: 24, ME: 22, MK: 19, MT: 31, NL: 18, NO: 15, PK: 24, PL: 28, PS: 29, PT: 25,
  QA: 29, RO: 24, RS: 22, SA: 24, SE: 24, SI: 19, SK: 24, SM: 27, SV: 28, TL: 23, TR: 26, UA: 29, VA: 22, VG: 24, XK: 20,
  // Afrique (IBAN adopté)
  BF: 28, BI: 16, BJ: 28, CF: 27, CG: 27, CI: 28, CM: 27, CV: 25, DJ: 27, DZ: 26, EG: 29, GA: 27, GQ: 27, GW: 25,
  KM: 27, LY: 25, MA: 28, MG: 27, ML: 28, MR: 27, MU: 30, NE: 28, SC: 31, SD: 18, SN: 28, SO: 23, ST: 25, TD: 27,
  TG: 28, TN: 24,
};

const LOCAL_RULES = {
  NG: { regex: /^\d{10}$/, min: 10, max: 10 }, // NUBAN
};
const LOCAL_DEFAULT = { regex: /^[A-Z0-9]{6,34}$/, min: 6, max: 34 };

const cleanCountry = (v) => String(v ?? '').trim().toUpperCase();
const cleanNumber = (v) => String(v ?? '').replace(/[\s-]+/g, '').toUpperCase();

function ibanChecksumOk(iban) {
  const rearranged = iban.slice(4) + iban.slice(0, 4);
  let rem = 0;
  for (const ch of rearranged) {
    const v = ch >= 'A' && ch <= 'Z' ? String(ch.charCodeAt(0) - 55) : ch;
    for (const d of v) rem = (rem * 10 + Number(d)) % 97;
  }
  return rem === 1;
}

/** Décrit ce qu'on attend pour un pays (sert aussi au formulaire). */
function bankAccountRule(country) {
  const cc = cleanCountry(country);
  if (IBAN_LENGTHS[cc]) return { kind: 'iban', country: cc, length: IBAN_LENGTHS[cc] };
  const local = LOCAL_RULES[cc] || LOCAL_DEFAULT;
  return { kind: 'local', country: cc, min: local.min, max: local.max };
}

/**
 * @returns {{ok:true, country:string, number:string, kind:string}|{ok:false, code:string, message:string}}
 * codes : country | format | length | checksum
 */
function validateBankAccount(country, number) {
  const cc = cleanCountry(country);
  if (!/^[A-Z]{2}$/.test(cc)) return { ok: false, code: 'country', message: 'account_country_code must be a 2-letter country code' };
  const num = cleanNumber(number);
  const rule = bankAccountRule(cc);

  if (rule.kind === 'iban') {
    if (!/^[A-Z0-9]+$/.test(num) || num.slice(0, 2) !== cc) {
      return { ok: false, code: 'format', message: `IBAN for ${cc} must start with ${cc}` };
    }
    if (num.length !== rule.length) {
      return { ok: false, code: 'length', message: `IBAN for ${cc} must have ${rule.length} characters` };
    }
    if (!ibanChecksumOk(num)) return { ok: false, code: 'checksum', message: 'IBAN check digits are invalid' };
    return { ok: true, country: cc, number: num, kind: 'iban' };
  }

  const local = LOCAL_RULES[cc] || LOCAL_DEFAULT;
  if (!local.regex.test(num)) {
    const code = /^[A-Z0-9]*$/.test(num) && !LOCAL_RULES[cc] ? 'length' : 'format';
    return {
      ok: false,
      code,
      message: LOCAL_RULES[cc]
        ? `Account number for ${cc} must be ${local.min} digits`
        : `Account number must be ${local.min} to ${local.max} letters or digits`,
    };
  }
  return { ok: true, country: cc, number: num, kind: 'local' };
}

module.exports = { IBAN_LENGTHS, bankAccountRule, validateBankAccount, ibanChecksumOk, cleanCountry, cleanNumber };
