'use strict';

/**
 * Séparation par nom de domaine : l'espace admin vit sur ADMIN_HOST
 * (ex. admin.byexcellence-as.com), jamais sur le site public.
 *
 * Désactivé tant que ADMIN_HOST est vide (dev local, ou avant que le vhost existe).
 * Ce n'est PAS une frontière de sécurité à elle seule : mot de passe, 2FA et
 * requireRole() restent obligatoires. Cela évite seulement qu'un admin passe par le site public.
 */
function normalizeHost(h) {
  return String(h || '').trim().toLowerCase().replace(/:\d+$/, '').replace(/\.$/, '');
}

/** @returns {boolean} true si ce rôle a le droit de se connecter sur cet hôte. */
function loginAllowedOnHost({ adminHost, requestHost, role }) {
  const configured = normalizeHost(adminHost);
  if (!configured) return true;
  const onAdminHost = normalizeHost(requestHost) === configured;
  return role === 'admin' ? onAdminHost : !onAdminHost;
}

module.exports = { loginAllowedOnHost, normalizeHost };
