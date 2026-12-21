'use strict';

const { executeSQL } = require('../db/db');
const { JWT_SECRET, FRONTEND_ORIGIN } = require('../../constants/constant');
const { normalizePath, referrerHost, deviceFrom, isBot, visitorHash } = require('../utils/analytics');

const ownHost = () => { try { return new URL(FRONTEND_ORIGIN).hostname; } catch { return ''; } };

/** POST /api/public/track — une page vue, sans cookie ni donnée personnelle. Répond toujours 204. */
exports.track = async (req, res) => {
  try {
    const ua = String(req.headers['user-agent'] || '');
    const path = normalizePath(req.body?.path);
    if (!path || isBot(ua)) return res.status(204).end();
    const day = new Date().toISOString().slice(0, 10);
    const visitor = visitorHash({ ip: req.ip, ua, day, secret: JWT_SECRET });
    await executeSQL(
      'INSERT INTO page_views (day, visitor, path, referrer, device) VALUES (?, ?, ?, ?, ?)',
      [day, visitor, path, referrerHost(req.body?.referrer, ownHost()), deviceFrom(ua)],
    );
  } catch (e) {
    console.warn('[analytics] track:', e.message);
  }
  return res.status(204).end();
};

const clampDays = (v) => Math.min(90, Math.max(1, parseInt(v, 10) || 30));

/** GET /api/analytics/admin?days=30 — visiteurs et pages vues (réservé aux admins « rois »). */
exports.summary = async (req, res) => {
  try {
    const days = clampDays(req.query.days);
    const since = new Date(Date.now() - (days - 1) * 86400000).toISOString().slice(0, 10);
    const [totals, daily, pages, refs, devices, today] = await Promise.all([
      executeSQL('SELECT COUNT(*) AS views, COUNT(DISTINCT CONCAT(day, visitor)) AS visits, COUNT(DISTINCT visitor) AS visitors FROM page_views WHERE day >= ?', [since]),
      executeSQL('SELECT day, COUNT(*) AS views, COUNT(DISTINCT visitor) AS visitors FROM page_views WHERE day >= ? GROUP BY day ORDER BY day', [since]),
      executeSQL('SELECT path, COUNT(*) AS views, COUNT(DISTINCT visitor) AS visitors FROM page_views WHERE day >= ? GROUP BY path ORDER BY views DESC LIMIT 10', [since]),
      executeSQL("SELECT referrer, COUNT(*) AS views FROM page_views WHERE day >= ? AND referrer <> '' GROUP BY referrer ORDER BY views DESC LIMIT 10", [since]),
      executeSQL('SELECT device, COUNT(DISTINCT CONCAT(day, visitor)) AS visits FROM page_views WHERE day >= ? GROUP BY device', [since]),
      executeSQL('SELECT COUNT(DISTINCT visitor) AS visitors FROM page_views WHERE day = ?', [new Date().toISOString().slice(0, 10)]),
    ]);
    const row = (r) => (Array.isArray(r) ? r[0] : r) || {};
    const byDay = new Map((daily || []).map((d) => [String(d.day).slice(0, 10), d]));
    const series = [];
    for (let i = 0; i < days; i += 1) {
      const key = new Date(Date.now() - (days - 1 - i) * 86400000).toISOString().slice(0, 10);
      const d = byDay.get(key);
      series.push({ day: key, views: Number(d?.views || 0), visitors: Number(d?.visitors || 0) });
    }
    const direct = Number(row(totals).views || 0) - (refs || []).reduce((n, r) => n + Number(r.views), 0);
    res.json({
      days,
      totals: {
        visitors: Number(row(totals).visitors || 0),
        visits: Number(row(totals).visits || 0),
        page_views: Number(row(totals).views || 0),
        today_visitors: Number(row(today).visitors || 0),
      },
      series,
      top_pages: (pages || []).map((p) => ({ path: p.path, views: Number(p.views), visitors: Number(p.visitors) })),
      referrers: (refs || []).map((r) => ({ host: r.referrer, views: Number(r.views) })),
      direct_views: Math.max(0, direct),
      devices: (devices || []).map((d) => ({ device: d.device, visits: Number(d.visits) })),
    });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
};
