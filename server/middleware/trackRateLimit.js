const { rateLimit, ipKeyGenerator } = require('express-rate-limit');

/** Comptage des visites : 120 pages vues par minute et par IP, largement au-dessus d'un humain. */
module.exports = rateLimit({
  windowMs: 60 * 1000,
  max: 120,
  standardHeaders: false,
  legacyHeaders: false,
  statusCode: 204,
  message: '',
  keyGenerator: (req) => `track:${ipKeyGenerator(req.ip || req.socket?.remoteAddress || '127.0.0.1')}`,
});
