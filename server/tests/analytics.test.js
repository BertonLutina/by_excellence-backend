'use strict';

process.env.JWT_SECRET = 'test-secret-for-analytics';

const test = require('node:test');
const assert = require('node:assert/strict');
const { normalizePath, referrerHost, deviceFrom, isBot, visitorHash } = require('../utils/analytics');
const { buildRobots, buildSitemap } = require('../utils/seoFiles');

test('chemin : sans requête, en minuscules, sans slash final', () => {
  assert.equal(normalizePath('/Providers/?q=mariage#top'), '/providers');
  assert.equal(normalizePath('/'), '/');
});

test('chemins privés, invalides ou trop longs : ignorés', () => {
  assert.equal(normalizePath('/admin/dashboard'), null);
  assert.equal(normalizePath('/login'), null);
  assert.equal(normalizePath('/clientdashboard'), null);
  assert.equal(normalizePath('https://evil.com'), null);
  assert.equal(normalizePath('/a<script>'), null);
  assert.equal(normalizePath('/' + 'a'.repeat(200)), null);
  assert.equal(normalizePath(42), null);
});

test('référent : hôte seul, vide si direct ou notre propre site', () => {
  assert.equal(referrerHost('https://www.google.com/search?q=x', 'byexcellence-as.com'), 'google.com');
  assert.equal(referrerHost('https://byexcellence-as.com/about', 'byexcellence-as.com'), '');
  assert.equal(referrerHost('', 'x.com'), '');
  assert.equal(referrerHost('pas une url', 'x.com'), '');
});

test('appareil et robots', () => {
  assert.equal(deviceFrom('Mozilla/5.0 (iPhone; CPU iPhone OS 17)'), 'mobile');
  assert.equal(deviceFrom('Mozilla/5.0 (iPad; CPU OS 17)'), 'tablet');
  assert.equal(deviceFrom('Mozilla/5.0 (Macintosh)'), 'desktop');
  assert.equal(isBot('Googlebot/2.1'), true);
  assert.equal(isBot(''), true);
  assert.equal(isBot('Mozilla/5.0 (Macintosh) Safari/605'), false);
});

test('visiteur anonyme : stable dans la journée, différent d\'un jour à l\'autre', () => {
  const a = { ip: '1.2.3.4', ua: 'UA', day: '2026-12-21', secret: 's' };
  assert.equal(visitorHash(a), visitorHash(a));
  assert.notEqual(visitorHash(a), visitorHash({ ...a, day: '2026-12-22' }));
  assert.equal(visitorHash(a).length, 16);
  assert.ok(!visitorHash(a).includes('1.2.3.4'));
});

test('robots.txt bloque les espaces connectés et annonce le sitemap', () => {
  const r = buildRobots('https://byexcellence-as.com/');
  assert.match(r, /Disallow: \/admin/);
  assert.match(r, /Disallow: \/api\//);
  assert.match(r, /Sitemap: https:\/\/byexcellence-as\.com\/sitemap\.xml/);
});

test('sitemap : pages publiques seulement', () => {
  const x = buildSitemap('https://byexcellence-as.com', '2026-12-21');
  assert.match(x, /<loc>https:\/\/byexcellence-as\.com\/<\/loc>/);
  assert.match(x, /<loc>https:\/\/byexcellence-as\.com\/providers<\/loc>/);
  assert.doesNotMatch(x, /admin|login|dashboard/);
});

// --- contrôleur : l'insertion ne reçoit jamais d'IP ni de user-agent ---
const db = require('../db/db');
const calls = [];
db.executeSQL = async (sql, params) => { calls.push({ sql, params }); return []; };
const { track } = require('../controllers/analyticsController');
const mkRes = () => { const r = { code: 0 }; r.status = (c) => { r.code = c; return r; }; r.end = () => r; return r; };

test('track : page publique enregistrée sans IP ni user-agent', async () => {
  calls.length = 0;
  const res = mkRes();
  await track({ ip: '9.9.9.9', headers: { 'user-agent': 'Mozilla/5.0 (iPhone) Safari' }, body: { path: '/About', referrer: 'https://www.google.com/' } }, res);
  assert.equal(res.code, 204);
  assert.equal(calls.length, 1);
  const flat = JSON.stringify(calls[0].params);
  assert.ok(!flat.includes('9.9.9.9') && !flat.includes('iPhone'));
  assert.deepEqual(calls[0].params.slice(2), ['/about', 'google.com', 'mobile']);
});

test('track : robot, page privée ou chemin invalide : rien n\'est écrit', async () => {
  calls.length = 0;
  await track({ ip: '1.1.1.1', headers: { 'user-agent': 'Googlebot/2.1' }, body: { path: '/' } }, mkRes());
  await track({ ip: '1.1.1.1', headers: { 'user-agent': 'Mozilla/5.0 Safari' }, body: { path: '/admin/dashboard' } }, mkRes());
  await track({ ip: '1.1.1.1', headers: { 'user-agent': 'Mozilla/5.0 Safari' }, body: {} }, mkRes());
  assert.equal(calls.length, 0);
});
