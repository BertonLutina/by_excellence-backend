'use strict';

const { SUPER_ADMIN_EMAILS } = require('../../constants/constant');

/** Pages de l'espace admin qu'un admin « normal » peut recevoir. Le tableau de bord est toujours ouvert. */
const ADMIN_PERMISSIONS = ['requests', 'clients', 'providers', 'payments', 'escrow', 'payouts', 'support', 'categories', 'reviews', 'partnerships'];

const norm = (e) => String(e || '').trim().toLowerCase();

function superEmails() {
  return new Set(String(SUPER_ADMIN_EMAILS || '').split(',').map(norm).filter(Boolean));
}

const isSuperAdminEmail = (email) => superEmails().has(norm(email));

/** Texte/JSON stocké → liste de permissions valides, sans doublon. */
function parsePermissions(raw) {
  let list = raw;
  if (typeof raw === 'string') {
    try { list = JSON.parse(raw); } catch { list = []; }
  }
  if (!Array.isArray(list)) return [];
  return [...new Set(list.filter((k) => ADMIN_PERMISSIONS.includes(k)))];
}

/** Entrée API → liste valide, ou null si le format est incorrect. */
function cleanPermissions(input) {
  if (input == null) return [];
  if (!Array.isArray(input) || input.some((k) => typeof k !== 'string')) return null;
  if (input.some((k) => !ADMIN_PERMISSIONS.includes(k))) return null;
  return [...new Set(input)];
}

module.exports = { ADMIN_PERMISSIONS, isSuperAdminEmail, parsePermissions, cleanPermissions };
