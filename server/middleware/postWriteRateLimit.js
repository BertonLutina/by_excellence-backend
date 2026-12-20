const { rateLimit, ipKeyGenerator } = require('express-rate-limit');

/** Freine le spam de j'aime, commentaires et publications : par compte, à défaut par IP. */
module.exports = rateLimit({
  windowMs: 10 * 60 * 1000,
  max: 60,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many actions. Please slow down.' },
  statusCode: 429,
  keyGenerator: (req) =>
    req.user?.id != null
      ? `post:u${req.user.id}`
      : `post:ip:${ipKeyGenerator(req.ip || req.socket?.remoteAddress || '127.0.0.1')}`,
});
