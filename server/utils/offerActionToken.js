const crypto = require('crypto');
const { JWT_SECRET } = require('../../constants/constant');

/**
 * Jeton des liens « accepter / refuser » envoyés par e-mail.
 * HMAC-SHA256 de (offre + e-mail du client) avec une clé dérivée du secret serveur :
 * sans ce secret, le jeton ne peut pas être calculé à partir de l'id d'offre.
 * Les anciens jetons (base64 tronqué) sont volontairement refusés.
 */
function actionKey() {
  const secret = typeof JWT_SECRET === 'string' ? JWT_SECRET.trim() : '';
  if (!secret) throw new Error('JWT_SECRET is required to sign offer action links');
  // Séparation de domaine : la clé n'est jamais le secret JWT lui-même.
  return crypto.createHmac('sha256', secret).update('offer-action-link:v1').digest();
}

function makeOfferActionToken(offerId, clientEmail) {
  const message = `${String(offerId ?? '')}\n${String(clientEmail ?? '').trim().toLowerCase()}`;
  return crypto.createHmac('sha256', actionKey()).update(message).digest('base64url');
}

/** Comparaison en temps constant ; faux si l'un des deux jetons est absent ou de longueur différente. */
function tokensMatch(provided, expected) {
  if (typeof provided !== 'string' || typeof expected !== 'string') return false;
  const a = Buffer.from(provided, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

module.exports = { makeOfferActionToken, tokensMatch };
