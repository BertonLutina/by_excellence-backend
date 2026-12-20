const { rateLimit, ipKeyGenerator } = require('express-rate-limit');

/** Avis par QR : peu d'écritures par compte et par heure (anti-spam). */
module.exports = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 20,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many actions. Please slow down.' },
  statusCode: 429,
  keyGenerator: (req) =>
    req.user?.id != null
      ? `rev:u${req.user.id}`
      : `rev:ip:${ipKeyGenerator(req.ip || req.socket?.remoteAddress || '127.0.0.1')}`,
});
