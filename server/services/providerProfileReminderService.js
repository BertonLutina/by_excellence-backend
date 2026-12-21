'use strict';

const Provider = require('../models/Provider');
const User = require('../models/User');
const mailer = require('../utils/mailer');
const { FRONTEND_ORIGIN } = require('../../constants/constant');

const COOLDOWN_MS = 24 * 60 * 60 * 1000;
const lastSent = new Map(); // providerId -> timestamp (au mieux : perdu au redémarrage)
const MAX_BULK = 200;

const blank = (v) => !String(v ?? '').trim();
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

/** Éléments qui manquent encore pour que le profil soit complet et activable. */
function missingProfileItems(p) {
  const out = [];
  if (blank(p?.profession) || p.profession === 'Not specified') out.push('votre métier');
  if (blank(p?.bio)) out.push('votre présentation');
  if (blank(p?.city)) out.push('votre ville');
  if (blank(p?.photo_url)) out.push('votre photo de profil');
  if (blank(p?.vat_number)) out.push('votre numéro de TVA');
  if (blank(p?.siret)) out.push('votre numéro BCE/KBO');
  return out;
}

const isIncomplete = (p) => missingProfileItems(p).length > 0;

function buildEmail({ name, missing }) {
  const url = `${String(FRONTEND_ORIGIN || '').replace(/\/$/, '')}/providersettings`;
  return {
    subject: 'By Excellence AS — Finalisez votre profil pour être actif sur la plateforme',
    html: `
      <div style="font-family:Helvetica,Arial,sans-serif;color:#323232;line-height:1.5">
        <p>Bonjour ${esc(name)},</p>
        <p>Votre compte By Excellence AS est créé, mais votre profil n'est pas encore finalisé.
        Tant qu'il ne l'est pas, <strong>vous n'êtes pas actif sur la plateforme</strong> et les clients ne peuvent pas vous trouver.</p>
        <p>Il manque encore :</p>
        <ul>${missing.map((m) => `<li>${esc(m)}</li>`).join('')}</ul>
        <p><a href="${url}" style="display:inline-block;background:#0a0a5c;color:#fff;padding:12px 20px;border-radius:8px;text-decoration:none">Finaliser mon profil</a></p>
        <p style="color:#6b6b6b;font-size:12px">Si le bouton ne fonctionne pas : ${url}<br/>By Excellence AS — Nieuwstraat 19, 9552 Borsbeke (Herzele)</p>
      </div>`,
  };
}

/** Envoie le rappel à un prestataire. `force` ignore le délai de 24 h (clic explicite d'un admin sur un seul profil). */
async function sendProfileReminder(providerId, { force = false } = {}) {
  const provider = await Provider.findById(providerId);
  if (!provider) return { ok: false, code: 404, error: 'Provider not found' };
  const user = provider.user_id ? await User.findById(provider.user_id) : null;
  if (!user?.email) return { ok: false, code: 400, error: 'Provider has no email' };
  const missing = missingProfileItems(provider);
  if (!missing.length) return { ok: false, code: 400, error: 'Profile already complete', complete: true };
  if (!mailer.isMailConfigured()) return { ok: false, code: 503, error: 'Mail not configured' };
  const last = lastSent.get(Number(provider.id)) || 0;
  if (!force && Date.now() - last < COOLDOWN_MS) return { ok: false, code: 429, error: 'Reminded recently', skipped: true };

  const { subject, html } = buildEmail({ name: provider.display_name || user.full_name || 'Prestataire', missing });
  await mailer.sendMail({ to: user.email, subject, html });
  lastSent.set(Number(provider.id), Date.now());
  return { ok: true, emailed: true, missing };
}

/** Rappel à tous les prestataires au profil incomplet, sauf ceux relancés depuis moins de 24 h. */
async function sendBulkProfileReminders() {
  const rows = await Provider.findAll({ limit: 1000 });
  const result = { sent: 0, skipped: 0, failed: 0, complete: 0 };
  let n = 0;
  for (const p of Array.isArray(rows) ? rows : []) {
    if (p.status === 'inactive' || !isIncomplete(p)) { result.complete += 1; continue; }
    if (n >= MAX_BULK) { result.skipped += 1; continue; }
    n += 1;
    try {
      const r = await sendProfileReminder(p.id);
      if (r.ok) result.sent += 1;
      else if (r.skipped) result.skipped += 1;
      else if (r.code === 503) return { ...result, failed: result.failed + 1, mailNotConfigured: true };
      else result.failed += 1;
    } catch {
      result.failed += 1;
    }
  }
  return result;
}

module.exports = { missingProfileItems, isIncomplete, sendProfileReminder, sendBulkProfileReminders, buildEmail, _lastSent: lastSent };
