const jwt = require('jsonwebtoken');
const { JWT_SECRET } = require('../../constants/constant');

const MOBILE_HEADER = 'x-app-client';

const isMobile = (req) => String(req.headers[MOBILE_HEADER] || '').toLowerCase() === 'mobile';

/**
 * L'administration n'existe que sur le web. L'application mobile (en-tête X-App-Client: mobile)
 *  - ne peut pas ouvrir de session administrateur (la connexion répond 403, sans jeton) ;
 *  - ne peut pas utiliser un jeton administrateur déjà émis.
 * Ce n'est pas une frontière d'authentification (l'en-tête est déclaratif) : c'est un garde-fou
 * qui réduit la surface mobile. Les droits restent contrôlés par requireRole / entityAccess.
 */
function mobileAdminGuard(req, res, next) {
  if (!isMobile(req)) return next();

  const header = req.headers.authorization;
  if (header && header.startsWith('Bearer ') && JWT_SECRET) {
    try {
      const claims = jwt.verify(header.slice(7), JWT_SECRET);
      if (claims?.role === 'admin') {
        return res.status(403).json({ error: 'Administration is web-only', code: 'ADMIN_WEB_ONLY' });
      }
    } catch {
      /* jeton invalide : authenticate répondra 401 */
    }
  }

  // Connexion : on retient la réponse pour ne jamais livrer un jeton admin à un mobile.
  const send = res.json.bind(res);
  res.json = (payload) => {
    if ((payload?.user?.role === 'admin' && payload?.token) || payload?.requires_2fa || payload?.requires_2fa_setup) {
      res.status(403);
      return send({ error: 'Administration is web-only', code: 'ADMIN_WEB_ONLY' });
    }
    return send(payload);
  };
  return next();
}

module.exports = mobileAdminGuard;
module.exports.isMobile = isMobile;
