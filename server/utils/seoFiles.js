'use strict';

/** Pages publiques à faire connaître à Google (chemin, fréquence, priorité). */
const SITEMAP_PAGES = [
  ['/', 'weekly', '1.0'],
  ['/providers', 'daily', '0.9'],
  ['/allcategories', 'weekly', '0.8'],
  ['/about', 'monthly', '0.6'],
  ['/contact', 'monthly', '0.6'],
  ['/helpcenter', 'monthly', '0.5'],
  ['/providerhome', 'monthly', '0.7'],
  ['/legal', 'yearly', '0.2'],
];

/** Espaces connectés et pages techniques : jamais indexés. */
const DISALLOW = [
  '/admin', '/api/', '/login', '/register', '/providerlogin', '/providerregister', '/providersignup',
  '/forgotpassword', '/resetpassword', '/verifyemail', '/stripecheckout', '/oauthconsent',
  '/clientdashboard', '/clientsettings', '/providerdashboard', '/providersettings', '/paymenthistory',
];

const origin = (o) => String(o || '').replace(/\/+$/, '');

function buildRobots(siteOrigin) {
  const o = origin(siteOrigin);
  return ['User-agent: *', 'Allow: /', ...DISALLOW.map((p) => `Disallow: ${p}`), '', `Sitemap: ${o}/sitemap.xml`, ''].join('\n');
}

function buildSitemap(siteOrigin, today = new Date().toISOString().slice(0, 10)) {
  const o = origin(siteOrigin);
  const urls = SITEMAP_PAGES.map(([p, freq, prio]) =>
    `  <url><loc>${o}${p}</loc><lastmod>${today}</lastmod><changefreq>${freq}</changefreq><priority>${prio}</priority></url>`);
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.join('\n')}\n</urlset>\n`;
}

module.exports = { buildRobots, buildSitemap, SITEMAP_PAGES, DISALLOW };
