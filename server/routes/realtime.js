const router = require('express').Router();
const jwt = require('jsonwebtoken');
const sseBus = require('../realtime/sseBus');
const { JWT_SECRET } = require('../../constants/constant');
const { isDisabledAccount } = require('../middleware/auth');

/** EventSource cannot set headers; the web client now uses fetch + Authorization. */
function resolveUser(req) {
  const header = req.headers.authorization;
  const token = header && header.startsWith('Bearer ') ? header.slice(7) : null;
  if (!token) return null;
  if (!JWT_SECRET) return null;
  try {
    const claims = jwt.verify(token, JWT_SECRET);
    return claims?.purpose ? null : claims; // un jeton provisoire 2FA n'ouvre pas le flux
  } catch {
    return null;
  }
}

router.get('/sse', async (req, res) => {
  const user = resolveUser(req);
  if (!user || !user.id) return res.status(401).json({ error: 'Unauthorized' });
  try {
    if (await isDisabledAccount(user)) {
      return res.status(401).json({ error: 'This account is disabled', code: 'ACCOUNT_DISABLED' });
    }
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }

  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders?.();

  // Initial event so client knows stream is active.
  res.write(`event: connected\n`);
  res.write(`data: ${JSON.stringify({ ok: true, user_id: user.id })}\n\n`);

  const unsubscribe = sseBus.subscribe(user.id, res);
  const keepAlive = setInterval(() => {
    res.write(`event: ping\n`);
    res.write(`data: ${JSON.stringify({ ts: Date.now() })}\n\n`);
  }, 20000);

  req.on('close', () => {
    clearInterval(keepAlive);
    unsubscribe();
  });
});

module.exports = router;
