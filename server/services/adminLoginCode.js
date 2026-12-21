'use strict';

/**
 * Code de connexion des administrateurs envoyé par e-mail (6 chiffres, valable 5 minutes).
 * Sans état : le jeton provisoire contient l'empreinte HMAC du code, jamais le code lui-même.
 * Un jeton provisoire ne sert qu'une fois.
 */

const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const { JWT_SECRET } = require('../../constants/constant');
const mailer = require('../utils/mailer');

const TTL_SEC = 5 * 60;
const used = new Map(); // jti -> expiration (ms)

const digest = (userId, code) => crypto.createHmac('sha256', JWT_SECRET).update(`admin-login:${userId}:${code}`).digest('hex');
const newCode = () => String(crypto.randomInt(0, 1000000)).padStart(6, '0');

function purgeUsed(now = Date.now()) {
  for (const [k, exp] of used) if (exp <= now) used.delete(k);
}

/** Crée un code, l'envoie par e-mail et renvoie le jeton provisoire (ou lève une erreur si l'envoi est impossible). */
async function issue(user) {
  if (!mailer.isMailConfigured()) throw Object.assign(new Error('Mail not configured'), { status: 503, code: 'MAIL_NOT_CONFIGURED' });
  const code = newCode();
  const jti = crypto.randomBytes(8).toString('hex');
  const token = jwt.sign({ id: user.id, purpose: 'admin-2fa', mode: 'email', ch: digest(user.id, code), jti }, JWT_SECRET, { expiresIn: TTL_SEC });
  await mailer.sendMail({
    to: user.email,
    subject: 'Votre code de connexion — By Excellence African Services',
    html: `<div style="font-family:Arial,sans-serif;max-width:480px;margin:auto;color:#0a0a5c">
      <h2>Code de connexion administrateur</h2>
      <p>Bonjour ${String(user.full_name || '').replace(/[<>&]/g, '')},</p>
      <p>Voici votre code de connexion (valable 5 minutes) :</p>
      <p style="font-size:32px;letter-spacing:8px;font-weight:bold;text-align:center">${code}</p>
      <p>Si vous n'êtes pas à l'origine de cette connexion, changez votre mot de passe sans attendre.</p>
    </div>`,
  });
  return token;
}

/** true si le code correspond au jeton provisoire (et le consomme). */
function verify(challenge, code) {
  purgeUsed();
  if (!challenge?.ch || !challenge?.jti || used.has(challenge.jti)) return false;
  const given = digest(challenge.id, String(code || '').replace(/\s/g, ''));
  const a = Buffer.from(given);
  const b = Buffer.from(challenge.ch);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return false;
  used.set(challenge.jti, Date.now() + TTL_SEC * 1000);
  return true;
}

module.exports = { issue, verify, digest };
