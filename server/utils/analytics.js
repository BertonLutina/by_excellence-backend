'use strict';

const crypto = require('crypto');

/** Chemins qui ne comptent pas comme des visites publiques (espaces connectés, API, connexion). */
const PRIVATE_PREFIXES = [
  '/admin', '/api', '/login', '/register', '/providerlogin', '/providerregister', '/providersignup',
  '/forgotpassword', '/resetpassword', '/verifyemail', '/stripecheckout', '/oauthconsent',
  '/clientdashboard', '/clientsettings', '/clientrequestdetail', '/clientfindproviders', '/paymenthistory',
  '/providerdashboard', '/providersettings', '/providerrequestdetail', '/dashboard',
];

const BOT_RE = /bot|crawl|spider|slurp|bing|facebookexternalhit|preview|headless|lighthouse|monitor|curl|wget|python-requests|axios|node-fetch/i;

/** Chemin propre : sans requête ni ancre, en minuscules, 120 caractères max ; null si invalide ou privé. */
function normalizePath(raw) {
  if (typeof raw !== 'string') return null;
  let p = raw.split('#')[0].split('?')[0].trim().toLowerCase();
  if (!p.startsWith('/') || p.length > 120 || /[\s<>"'\\]/.test(p)) return null;
  if (p.length > 1) p = p.replace(/\/+$/, '');
  if (PRIVATE_PREFIXES.some((x) => p === x || p.startsWith(`${x}/`))) return null;
  return p || '/';
}

/** Hôte du site d'origine (sans chemin ni requête) ; vide si direct ou si c'est notre propre site. */
function referrerHost(raw, ownHost) {
  if (typeof raw !== 'string' || !raw) return '';
  try {
    const host = new URL(raw).hostname.replace(/^www\./, '').toLowerCase().slice(0, 100);
    return host === String(ownHost || '').replace(/^www\./, '').toLowerCase() ? '' : host;
  } catch {
    return '';
  }
}

function deviceFrom(ua = '') {
  if (/ipad|tablet/i.test(ua)) return 'tablet';
  if (/mobi|android|iphone/i.test(ua)) return 'mobile';
  return 'desktop';
}

const isBot = (ua = '') => !ua || BOT_RE.test(ua);

/** Visiteur anonyme : change chaque jour, impossible à relier à une personne ou d'un jour à l'autre. */
function visitorHash({ ip, ua, day, secret }) {
  return crypto.createHash('sha256').update(`${secret}|${day}|${ip}|${ua}`).digest('hex').slice(0, 16);
}

module.exports = { normalizePath, referrerHost, deviceFrom, isBot, visitorHash };
