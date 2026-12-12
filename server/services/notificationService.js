const { isTestPayment } = require('../utils/paymentTestMode');
const { executeSQL } = require('../db/db');
const sseBus = require('../realtime/sseBus');
const { resolveClientUserId: getClientUserId } = require('../utils/requestClient');
const ServiceRequest = require('../models/ServiceRequest');
const Offer = require('../models/Offer');
const Payment = require('../models/Payment');
const Provider = require('../models/Provider');
const User = require('../models/User');
const { sendMail } = require('../utils/mailer');
const { emailWantsEmail, userWantsEmail, wantsEmail } = require('../utils/emailPreferences');
const { userWantsInApp } = require('../utils/inAppNotificationPreferences');
const { FRONTEND_ORIGIN } = require('../../constants/constant');
const { sendStatusNotification, STATUS_CONFIG, emailTemplate } = require('./statusNotificationService');

const OFFER_STATUS_CONFIG = {
  sent_to_admin: {
    label: 'Nouvelle offre à valider',
    emoji: '📋',
    admin: true,
    provider: false,
    client: false,
  },
  sent_to_client: {
    label: 'Offre disponible',
    emoji: '📨',
    admin: false,
    provider: true,
    client: true,
  },
  accepted: {
    label: 'Offre acceptée',
    emoji: '✅',
    admin: true,
    provider: true,
    client: false,
  },
  rejected: {
    label: 'Offre refusée',
    emoji: '❌',
    admin: true,
    provider: true,
    client: false,
  },
};

function appBase() {
  return String(FRONTEND_ORIGIN || '').replace(/\/$/, '');
}

async function getAdminUserIds() {
  const rows = await executeSQL(`SELECT user_id FROM admins WHERE status = 'active'`);
  return [...new Set((Array.isArray(rows) ? rows : []).map((r) => Number(r.user_id)).filter(Boolean))];
}

async function getProviderUserId(providerId) {
  if (!providerId) return null;
  const rows = await executeSQL('SELECT user_id FROM providers WHERE id = ?', [providerId]);
  const r = Array.isArray(rows) ? rows[0] : rows;
  return r?.user_id ? Number(r.user_id) : null;
}

async function sendPrefEmail(userId, prefKey, { subject, title, bodyHtml, ctaUrl, ctaLabel }) {
  const u = await User.findById(userId);
  if (!u?.email || !wantsEmail(u, prefKey)) return;
  await sendMail({
    to: u.email,
    subject,
    html: emailTemplate(title, bodyHtml, ctaUrl, ctaLabel),
  }).catch((e) => console.warn(`[email ${prefKey}]`, e.message));
}

async function insertNotification(userId, { type, title, body, payload }) {
  const uid = Number(userId);
  if (!uid) return null;
  if (type && !(await userWantsInApp(uid, type))) return null;
  const result = await executeSQL(
    `INSERT INTO notifications (user_id, type, title, body, payload) VALUES (?, ?, ?, ?, ?)`,
    [uid, type, title, body, JSON.stringify(payload || {})]
  );
  const insertId = result?.insertId ?? (Array.isArray(result) ? result[0]?.insertId : null);
  const row = {
    id: insertId,
    user_id: uid,
    type,
    title,
    body,
    payload: payload || {},
    is_read: false,
    created_at: new Date().toISOString(),
  };
  sseBus.publishToUser(uid, 'Notification:created', row);
  return row;
}

async function insertForUsers(userIds, data) {
  const ids = [...new Set((userIds || []).map((id) => Number(id)).filter(Boolean))];
  const rows = [];
  for (const userId of ids) {
    rows.push(await insertNotification(userId, data));
  }
  return rows;
}

const ID_TO_ROLE = { 1: 'client', 2: 'provider', 3: 'admin' };

function resolveUserRole(userOrRole) {
  if (userOrRole == null) return 'client';
  const raw =
    typeof userOrRole === 'object'
      ? userOrRole.role ?? userOrRole.role_id
      : userOrRole;
  if (raw === 'client' || raw === 'provider' || raw === 'admin') return raw;
  return ID_TO_ROLE[Number(raw)] || 'client';
}

/** Paths must be lowercase to match frontend createPageUrl / App routePath. */
function detailUrlForRole(role, requestId, offerId, { chat = false } = {}) {
  const base = appBase();
  const rid = encodeURIComponent(requestId);
  const chatQ = chat ? '&chat=1' : '';
  const resolved = resolveUserRole(role);
  if (resolved === 'admin') {
    return `${base}/adminrequestdetail?id=${rid}${chatQ}`;
  }
  if (resolved === 'provider') {
    const offerQ = offerId ? `&offer=${encodeURIComponent(offerId)}` : '';
    return `${base}/providerdashboard?request=${rid}${offerQ}${chatQ}`;
  }
  return `${base}/clientrequestdetail?id=${rid}${chatQ}`;
}

async function notifyNewMessage(messageRow, audienceUserIds) {
  const senderId = Number(messageRow.sender_id);
  const recipientIds = (audienceUserIds || []).filter((id) => Number(id) !== senderId);
  if (!recipientIds.length) return;

  const preview = String(messageRow.content || '').trim().slice(0, 120);
  const title = 'Nouveau message';
  const body = preview
    ? `${preview}${messageRow.content?.length > 120 ? '…' : ''}`
    : 'Vous avez reçu un nouveau message.';

  for (const userId of recipientIds) {
    const user = await User.findById(userId);
    const role = resolveUserRole(user);
    const href = detailUrlForRole(role, messageRow.request_id, messageRow.offer_id, { chat: true });
    await insertNotification(userId, {
      type: 'new_message',
      title,
      body,
      payload: {
        request_id: messageRow.request_id,
        offer_id: messageRow.offer_id ?? null,
        message_id: messageRow.id,
        href,
        open_chat: true,
      },
    });
  }
}

async function getCollaboratorUserIds(requestId, { statuses = ['accepted', 'invited'] } = {}) {
  const st = (statuses || []).map((s) => `'${s}'`).join(',');
  const rows = await executeSQL(
    `SELECT provider_id FROM service_request_collaborators
     WHERE request_id = ? AND status IN (${st})`,
    [Number(requestId)]
  );
  const ids = [];
  for (const row of Array.isArray(rows) ? rows : []) {
    const uid = await getProviderUserId(row.provider_id);
    if (uid) ids.push(uid);
  }
  return [...new Set(ids)];
}

/**
 * Notify all providers in a combo request + admin + client.
 */
async function notifyComboRequestCreated(requestRow) {
  if (!requestRow?.id) return;
  const requestId = requestRow.id;
  const collaborators = requestRow.collaborators || [];
  const providerIds = collaborators.length
    ? collaborators.map((c) => Number(c.provider_id)).filter(Boolean)
    : [];

  const providerUserIds = [];
  for (const pid of providerIds) {
    const uid = await getProviderUserId(pid);
    if (uid) providerUserIds.push(uid);
  }

  const adminIds = await getAdminUserIds();
  const clientUserId = await getClientUserId(requestRow);
  const title = '🤝 Nouvelle demande combo';
  const body = `Demande #${String(requestId).slice(-6)} — ${requestRow.client_name || 'Client'}`;

  const targets = [
    ...providerUserIds.map((userId) => ({
      userId,
      href: detailUrlForRole('provider', requestId),
    })),
    ...adminIds.map((userId) => ({
      userId,
      href: detailUrlForRole('admin', requestId),
    })),
  ];
  if (clientUserId) {
    targets.push({ userId: clientUserId, href: detailUrlForRole('client', requestId) });
  }

  for (const t of targets) {
    await insertNotification(t.userId, {
      type: 'combo_request',
      title,
      body,
      payload: { request_id: requestId, href: t.href, is_combo: true },
    });
  }

  for (const t of targets) {
    await sendPrefEmail(t.userId, 'combo.request', {
      subject: `[By Excellence] ${title}`,
      title,
      bodyHtml: `<p>${body}</p><p style="color:#666;font-size:13px;">Connectez-vous pour voir les détails de la demande combo.</p>`,
      ctaUrl: t.href.startsWith('http') ? t.href : `${appBase()}${t.href}`,
      ctaLabel: 'Voir la demande',
    });
  }
}

async function notifyCollaborationInvite(requestId, invitedProviderId, invitedByProviderId) {
  const invitedUserId = await getProviderUserId(invitedProviderId);
  if (!invitedUserId) return;

  const leadRows = invitedByProviderId
    ? await executeSQL('SELECT display_name FROM providers WHERE id = ?', [invitedByProviderId])
    : [];
  const leadName = (Array.isArray(leadRows) ? leadRows[0] : leadRows)?.display_name;

  await insertNotification(invitedUserId, {
    type: 'collaboration_invite',
    title: '📩 Invitation à collaborer',
    body: leadName
      ? `${leadName} vous invite sur la demande #${String(requestId).slice(-6)}`
      : `Invitation sur la demande #${String(requestId).slice(-6)}`,
    payload: {
      request_id: requestId,
      provider_id: invitedProviderId,
      href: detailUrlForRole('provider', requestId),
    },
  });

  const inviteTitle = '📩 Invitation à collaborer';
  const inviteBody = leadName
    ? `<p><strong>${leadName}</strong> vous invite à collaborer sur la demande #${String(requestId).slice(-6)}.</p>`
    : `<p>Vous êtes invité à collaborer sur la demande #${String(requestId).slice(-6)}.</p>`;
  const href = detailUrlForRole('provider', requestId);

  await sendPrefEmail(invitedUserId, 'collaboration.invite', {
    subject: `[By Excellence] ${inviteTitle}`,
    title: inviteTitle,
    bodyHtml: inviteBody,
    ctaUrl: href.startsWith('http') ? href : `${appBase()}${href}`,
    ctaLabel: 'Voir la demande',
  });

  const inviterUserId = invitedByProviderId ? await getProviderUserId(invitedByProviderId) : null;
  if (inviterUserId) {
    await sendPrefEmail(inviterUserId, 'collaboration.invite', {
      subject: '[By Excellence] Invitation envoyée',
      title: '📩 Invitation envoyée',
      bodyHtml: `<p>Votre invitation de collaboration pour la demande #${String(requestId).slice(-6)} a été envoyée.</p>`,
      ctaUrl: href.startsWith('http') ? href : `${appBase()}${href}`,
      ctaLabel: 'Voir la demande',
    });
  }
}

async function notifyCollaborationResponse(requestId, providerId, status) {
  const leadRows = await executeSQL(
    `SELECT provider_id FROM service_request_collaborators
     WHERE request_id = ? AND role = 'lead' AND status != 'removed' LIMIT 1`,
    [Number(requestId)]
  );
  const leadRow = Array.isArray(leadRows) ? leadRows[0] : leadRows;
  const leadProviderId = leadRow?.provider_id;
  const leadUserId = leadProviderId ? await getProviderUserId(leadProviderId) : null;
  const adminIds = await getAdminUserIds();

  const provRows = await executeSQL('SELECT display_name FROM providers WHERE id = ?', [providerId]);
  const pname = (Array.isArray(provRows) ? provRows[0] : provRows)?.display_name || 'Prestataire';
  const accepted = status === 'accepted';
  const title = accepted ? '✅ Collaboration acceptée' : '❌ Collaboration refusée';
  const body = `${pname} a ${accepted ? 'accepté' : 'refusé'} l'invitation — demande #${String(requestId).slice(-6)}`;

  const targets = [...adminIds];
  if (leadUserId) targets.push(leadUserId);

  for (const userId of [...new Set(targets)]) {
    await insertNotification(userId, {
      type: 'collaboration_response',
      title,
      body,
      payload: {
        request_id: requestId,
        provider_id: providerId,
        status,
        href: detailUrlForRole('admin', requestId),
      },
    });
  }

  if (leadUserId) {
    await sendPrefEmail(leadUserId, 'collaboration.response', {
      subject: `[By Excellence] ${title}`,
      title,
      bodyHtml: `<p>${body}</p>`,
      ctaUrl: detailUrlForRole('provider', requestId),
      ctaLabel: 'Voir la demande',
    });
  }
}

/**
 * Email + in-app for service_requests.status changes.
 */
async function notifyRequestStatusChange(requestId, newStatus, { sendEmail = true } = {}) {
  if (!requestId || !newStatus) return;
  const cfg = STATUS_CONFIG[newStatus];
  if (!cfg) return;

  const request = await ServiceRequest.findById(requestId);
  if (!request) return;

  const clientUserId = await getClientUserId(request);
  const providerUserId = await getProviderUserId(request.provider_id);
  const collaboratorUserIds = await getCollaboratorUserIds(requestId, { statuses: ['accepted'] });
  const adminIds = await getAdminUserIds();

  const title = `${cfg.emoji} ${cfg.label}`;
  const body = `Demande #${String(requestId).slice(-6)} — ${request.service_description || 'Prestation'}`;
  const payload = { request_id: requestId, status: newStatus, href: null };

  const targets = [];
  if (cfg.client && clientUserId) {
    targets.push({
      userId: clientUserId,
      href: detailUrlForRole('client', requestId),
    });
  }
  if (cfg.provider && providerUserId) {
    targets.push({
      userId: providerUserId,
      href: detailUrlForRole('provider', requestId),
    });
  }
  for (const uid of collaboratorUserIds) {
    if (uid === providerUserId) continue;
    targets.push({
      userId: uid,
      href: detailUrlForRole('provider', requestId),
    });
  }
  if (cfg.admin) {
    for (const adminId of adminIds) {
      targets.push({
        userId: adminId,
        href: detailUrlForRole('admin', requestId),
      });
    }
  }

  const seen = new Set();
  for (const t of targets) {
    if (seen.has(t.userId)) continue;
    seen.add(t.userId);
    await insertNotification(t.userId, {
      type: 'status_update',
      title,
      body,
      payload: { ...payload, href: t.href },
    });
  }

  if (sendEmail) {
    await sendStatusNotification({ request_id: requestId, new_status: newStatus }).catch((e) => {
      console.warn('[notifyRequestStatusChange] email failed:', e.message);
    });
  }
}

/**
 * Email + in-app for offers.status changes.
 */
async function notifyOfferStatusChange(offerId, newStatus, { sendEmail = true } = {}) {
  if (!offerId || !newStatus) return;
  const cfg = OFFER_STATUS_CONFIG[newStatus];
  if (!cfg) return;

  const offer = await Offer.findById(offerId);
  if (!offer) return;
  const request = await ServiceRequest.findById(offer.request_id);
  if (!request) return;

  const clientUserId = await getClientUserId(request);
  const providerUserId = await getProviderUserId(offer.provider_id);
  const adminIds = await getAdminUserIds();

  const title = `${cfg.emoji} ${cfg.label}`;
  const body = `Offre ${offer.total_amount ?? ''}€ — ${request.client_name || 'Client'}`;
  const shortId = String(request.id).slice(-6);

  const targets = [];
  if (cfg.client && clientUserId) {
    targets.push({ userId: clientUserId, role: 'client' });
  }
  if (cfg.provider && providerUserId) {
    targets.push({ userId: providerUserId, role: 'provider' });
  }
  if (cfg.admin) {
    for (const adminId of adminIds) targets.push({ userId: adminId, role: 'admin' });
  }

  for (const t of targets) {
    const href = detailUrlForRole(t.role, request.id, offer.id);
    await insertNotification(t.userId, {
      type: 'offer_status',
      title,
      body,
      payload: {
        request_id: request.id,
        offer_id: offer.id,
        status: newStatus,
        href,
      },
    });
  }

  if (!sendEmail) return;

  const admins = await User.findAll({ role: 'admin' });
  const prefKey = `offer.${newStatus}`;

  if (cfg.client && request.client_email && (await emailWantsEmail(request.client_email, prefKey))) {
    await sendMail({
      to: request.client_email,
      subject: `[By Excellence] ${title}`,
      html: emailTemplate(
        title,
        `<p>Bonjour ${request.client_name || ''},</p><p>${title} pour votre demande #${shortId}.</p>`,
        detailUrlForRole('client', request.id),
        'Voir ma demande'
      ),
    }).catch((e) => console.warn('[offer-email] client:', e.message));
  }

  if (cfg.provider && providerUserId && (await userWantsEmail(providerUserId, prefKey))) {
    const u = await User.findById(providerUserId);
    if (u?.email) {
      await sendMail({
        to: u.email,
        subject: `[By Excellence] ${title}`,
        html: emailTemplate(
          title,
          `<p>Bonjour,</p><p>${title} — demande de ${request.client_name || 'client'}.</p>`,
          detailUrlForRole('provider', request.id, offer.id),
          'Voir mes offres'
        ),
      }).catch((e) => console.warn('[offer-email] provider:', e.message));
    }
  }

  if (cfg.admin && admins.length) {
    for (const admin of admins) {
      if (!admin.email) continue;
      await sendMail({
        to: admin.email,
        subject: `[By Excellence Admin] ${title} — #${shortId}`,
        html: emailTemplate(
          title,
          `<p>${title} — ${request.client_name} / ${request.provider_name}.</p>`,
          detailUrlForRole('admin', request.id),
          'Voir la demande'
        ),
      }).catch((e) => console.warn('[offer-email] admin:', e.message));
    }
  }
}

async function listForUser(userId, { limit = 30, unreadOnly = false } = {}) {
  const uid = Number(userId);
  const safeLimit = Math.min(Math.max(Number(limit) || 30, 1), 100);
  const where = unreadOnly ? 'AND is_read = 0' : '';
  const rows = await executeSQL(
    `SELECT * FROM notifications WHERE user_id = ? ${where} ORDER BY created_at DESC LIMIT ${safeLimit}`,
    [uid]
  );
  return (Array.isArray(rows) ? rows : []).map((r) => {
    let payload = {};
    if (r.payload != null) {
      if (typeof r.payload === 'string') {
        try {
          payload = JSON.parse(r.payload || '{}') || {};
        } catch {
          payload = {};
        }
      } else if (typeof r.payload === 'object') {
        payload = r.payload;
      }
    }
    return {
      ...r,
      payload,
      is_read: Boolean(Number(r.is_read)),
    };
  });
}

async function countUnread(userId) {
  const rows = await executeSQL(
    'SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND is_read = 0',
    [Number(userId)]
  );
  const r = Array.isArray(rows) ? rows[0] : rows;
  return Number(r?.n || 0);
}

async function markRead(notificationId, userId) {
  await executeSQL(
    'UPDATE notifications SET is_read = 1 WHERE id = ? AND user_id = ?',
    [Number(notificationId), Number(userId)]
  );
  return { ok: true };
}

async function markAllRead(userId) {
  await executeSQL('UPDATE notifications SET is_read = 1 WHERE user_id = ? AND is_read = 0', [
    Number(userId),
  ]);
  return { ok: true };
}

async function notifyPartnershipInvite(partnershipId) {
  const rows = await executeSQL(
    `SELECT pp.id, pp.lead_provider_id, pp.partner_provider_id,
            lead.display_name AS lead_name
     FROM provider_partnerships pp
     INNER JOIN providers lead ON lead.id = pp.lead_provider_id
     WHERE pp.id = ? LIMIT 1`,
    [Number(partnershipId)]
  );
  const row = Array.isArray(rows) ? rows[0] : rows;
  if (!row) return;

  const invitedUserId = await getProviderUserId(row.partner_provider_id);
  const href = '/providersettings';
  const title = '📩 Invitation de partenariat';
  const body = row.lead_name
    ? `${row.lead_name} vous invite à un partenariat By Excellence`
    : 'Nouvelle invitation de partenariat';

  if (invitedUserId) {
    await insertNotification(invitedUserId, {
      type: 'partnership_invite',
      title,
      body,
      payload: { partnership_id: row.id, href },
    });
    await sendPrefEmail(invitedUserId, 'partnership.invite', {
      subject: `[By Excellence] ${title}`,
      title,
      bodyHtml: `<p>${body}.</p><p>Connectez-vous pour accepter le contrat et le périmètre proposés.</p>`,
      ctaUrl: `${appBase()}${href}`,
      ctaLabel: 'Voir le partenariat',
    });
  }

  const leadUserId = await getProviderUserId(row.lead_provider_id);
  if (leadUserId) {
    await sendPrefEmail(leadUserId, 'partnership.invite', {
      subject: '[By Excellence] Invitation de partenariat envoyée',
      title: '📩 Invitation envoyée',
      bodyHtml: '<p>Votre invitation de partenariat a été envoyée.</p>',
      ctaUrl: `${appBase()}${href}`,
      ctaLabel: 'Voir mes partenariats',
    });
  }
}

async function notifyPartnershipResponse(partnershipId, status) {
  const rows = await executeSQL(
    `SELECT pp.id, pp.lead_provider_id, pp.partner_provider_id,
            partner.display_name AS partner_name
     FROM provider_partnerships pp
     INNER JOIN providers partner ON partner.id = pp.partner_provider_id
     WHERE pp.id = ? LIMIT 1`,
    [Number(partnershipId)]
  );
  const row = Array.isArray(rows) ? rows[0] : rows;
  if (!row) return;

  const accepted = status === 'accepted';
  const title = accepted ? '✅ Partenariat accepté' : '❌ Partenariat refusé';
  const body = row.partner_name
    ? `${row.partner_name} a ${accepted ? 'accepté' : 'refusé'} le partenariat`
    : accepted
      ? 'Le partenaire a accepté'
      : 'Le partenaire a refusé';
  const href = '/providersettings';

  const leadUserId = await getProviderUserId(row.lead_provider_id);
  if (leadUserId) {
    await insertNotification(leadUserId, {
      type: 'partnership_response',
      title,
      body,
      payload: { partnership_id: row.id, status, href },
    });
    await sendPrefEmail(leadUserId, 'partnership.response', {
      subject: `[By Excellence] ${title}`,
      title,
      bodyHtml: `<p>${body}.</p>`,
      ctaUrl: `${appBase()}${href}`,
      ctaLabel: 'Voir le partenariat',
    });
  }
}

const shortRef = (id) => String(id).slice(-6);

/** The client asked to split the balance: admins decide, the provider is kept informed. */
async function notifyInstallmentRequested(offer) {
  if (!offer?.request_id) return;
  const title = '🗓️ Paiement en plusieurs fois demandé';
  const count = Number(offer.installment_count);
  const times = count > 1 ? `en ${count} fois` : 'en plusieurs fois';
  const body = `Demande #${shortRef(offer.request_id)} — le client souhaite payer ${times}`;
  const targets = (await getAdminUserIds()).map((userId) => ({ userId, role: 'admin' }));
  const providerUserId = await getProviderUserId(offer.provider_id);
  if (providerUserId) targets.push({ userId: providerUserId, role: 'provider' });
  for (const { userId, role } of targets) {
    await insertNotification(userId, {
      type: 'offer_status',
      title,
      body,
      payload: { request_id: offer.request_id, offer_id: offer.id, href: detailUrlForRole(role, offer.request_id, offer.id) },
    });
  }
}

/** An instalment that does not change the request status still has to be announced. */
async function notifyInstallmentPaid(payment) {
  if (!payment?.request_id) return;
  const request = await ServiceRequest.findById(payment.request_id);
  if (!request) return;
  const targets = [
    ['client', await getClientUserId(request)],
    ['provider', await getProviderUserId(request.provider_id)],
    ...(await getAdminUserIds()).map((id) => ['admin', id]),
  ];
  for (const [role, userId] of targets) {
    if (!userId) continue;
    await insertNotification(userId, {
      type: 'payment_received',
      title: payment.type === 'installment'
        ? `💳 Tranche ${payment.installment_index}/${payment.installment_total} reçue`
        : '💳 Paiement reçu',
      body: `${Number(payment.amount).toFixed(2)} € — demande #${shortRef(payment.request_id)}`,
      payload: { request_id: payment.request_id, href: detailUrlForRole(role, payment.request_id) },
    });
  }
}

async function notifyInstallmentDecision(offer) {
  if (!offer?.request_id) return;
  const request = await ServiceRequest.findById(offer.request_id);
  const clientUserId = request ? await getClientUserId(request) : null;
  if (!clientUserId) return;
  const approved = offer.installment_status === 'approved';
  await insertNotification(clientUserId, {
    type: 'offer_status',
    title: approved ? '✅ Paiement en plusieurs fois accepté' : '❌ Paiement en plusieurs fois refusé',
    body: `Demande #${shortRef(offer.request_id)}`,
    payload: { request_id: offer.request_id, offer_id: offer.id, href: detailUrlForRole('client', offer.request_id) },
  });
}

/** The provider agreed to instalments: the decision is now the admin's. */
async function notifyProviderAgreed(offer) {
  if (!offer?.request_id) return;
  for (const userId of await getAdminUserIds()) {
    await insertNotification(userId, {
      type: 'offer_status',
      title: '🗓️ Tranches : le prestataire est d’accord',
      body: `Demande #${shortRef(offer.request_id)} — à vous de décider`,
      payload: { request_id: offer.request_id, offer_id: offer.id, href: detailUrlForRole('admin', offer.request_id, offer.id) },
    });
  }
}

/** Notify the people of a request about its held money. */
async function notifyMoney(requestId, roles, title) {
  const request = await ServiceRequest.findById(requestId);
  if (!request) return;
  const targets = [];
  if (roles.includes('admin')) for (const userId of await getAdminUserIds()) targets.push({ userId, role: 'admin' });
  if (roles.includes('client')) targets.push({ userId: await getClientUserId(request), role: 'client' });
  if (roles.includes('provider')) targets.push({ userId: await getProviderUserId(request.provider_id), role: 'provider' });
  for (const { userId, role } of targets) {
    if (!userId) continue;
    await insertNotification(userId, {
      type: 'payment_received',
      title,
      body: `Demande #${shortRef(requestId)}`,
      payload: { request_id: requestId, href: detailUrlForRole(role, requestId) },
    });
  }
}

const notifyDisputeOpened = (dispute) =>
  notifyMoney(dispute.request_id, ['admin', dispute.opened_by_role === 'client' ? 'provider' : 'client'],
    '⚠️ Litige ouvert, argent bloqué');

const notifyDisputeResolved = (payment, resolution) =>
  notifyMoney(payment.request_id, ['client', 'provider'],
    resolution === 'release' ? '✅ Litige clos : paiement libéré' : '↩️ Litige clos : remboursement au client');

const notifyDeliveryConfirmed = (payment) =>
  notifyMoney(payment.request_id, ['admin', 'provider'], '✅ Prestation confirmée');

/** @param {'verified'|'activated'} change */
async function notifyProfileReviewed(providerId, change) {
  const userId = await getProviderUserId(providerId);
  if (!userId) return;
  const verified = change === 'verified';
  await insertNotification(userId, {
    type: 'profile_update',
    title: verified ? '✅ Profil vérifié' : '✅ Profil activé',
    body: verified
      ? 'Votre profil porte désormais la mention « Vérifié ».'
      : 'Votre profil est maintenant visible par les clients.',
    payload: { href: `${appBase()}/providersettings` },
  });
}

async function notifyPayoutSent(payout) {
  const userId = await getProviderUserId(payout?.provider_id);
  if (!userId) return;
  const payment = await Payment.findById(payout.payment_id);
  await insertNotification(userId, {
    type: 'payment_received',
    title: isTestPayment(payment) ? '[TEST] 💶 Virement d’essai' : '💶 Virement envoyé',
    body: `${Number(payout.amount).toFixed(2)} € ${isTestPayment(payment) ? 'en essai : aucun argent n’a été envoyé' : 'vous ont été virés'}${payment ? ` — demande #${shortRef(payment.request_id)}` : ''}`,
    payload: {
      request_id: payment?.request_id ?? null,
      href: payment ? detailUrlForRole('provider', payment.request_id) : `${appBase()}/providerdashboard`,
    },
  });
}

async function notifyReviewPublished(review) {
  const userId = await getProviderUserId(review?.provider_id);
  if (!userId) return;
  await insertNotification(userId, {
    type: 'review_published',
    title: '⭐ Nouvel avis',
    body: `Un client vous a donné ${Number(review.rating)}/5`,
    payload: { request_id: review.request_id ?? null, href: `${appBase()}/providerdashboard` },
  });
}

module.exports = {
  notifyProviderAgreed,
  notifyDisputeOpened,
  notifyDisputeResolved,
  notifyDeliveryConfirmed,
  notifyInstallmentRequested,
  notifyInstallmentDecision,
  notifyInstallmentPaid,
  notifyProfileReviewed,
  notifyPayoutSent,
  notifyReviewPublished,
  insertNotification,
  insertForUsers,
  notifyNewMessage,
  notifyRequestStatusChange,
  notifyOfferStatusChange,
  notifyComboRequestCreated,
  notifyCollaborationInvite,
  notifyCollaborationResponse,
  notifyPartnershipInvite,
  notifyPartnershipResponse,
  listForUser,
  countUnread,
  markRead,
  markAllRead,
  detailUrlForRole,
  resolveUserRole,
};
