const Payment = require('../models/Payment');
const Offer = require('../models/Offer');
const { executeSQL } = require('../db/db');
const { isTestPayment } = require('../utils/paymentTestMode');
const ServiceRequest = require('../models/ServiceRequest');
const { sendMail } = require('../utils/mailer');
const { emailWantsEmail } = require('../utils/emailPreferences');
const { FRONTEND_ORIGIN } = require('../../constants/constant');
const { ensurePaymentInvoiceStored } = require('./invoicePdfService');

function paymentEmailCopy(payment) {
  if (payment.type === 'deposit') {
    return {
      paymentType: 'Acompte',
      icon: '💰',
      receivedPhrase: 'acompte',
      extraHtml: `<p>Votre réservation est maintenant confirmée ! Le prestataire va vous contacter prochainement pour finaliser les détails.</p>`,
    };
  }
  if (payment.type === 'installment') {
    const idx = Number(payment.installment_index);
    const total = Number(payment.installment_total);
    const isLast = idx === total && total > 0;
    return {
      paymentType: isLast ? 'Dernière tranche' : `Tranche ${idx}/${total}`,
      icon: '💳',
      receivedPhrase: isLast ? 'dernier versement' : `tranche ${idx}/${total}`,
      extraHtml: isLast
        ? `<p>Merci : vous avez réglé l’ensemble de votre prestation. Nous espérons que tout se passera au mieux le jour J !</p>
           <p>N'hésitez pas à laisser un avis pour aider d'autres clients.</p>`
        : `<p>Merci pour ce versement. La prochaine échéance est disponible dans votre espace client lorsque vous le souhaitez.</p>`,
    };
  }
  if (payment.type === 'goods_full') {
    return {
      paymentType: 'Paiement',
      icon: '✅',
      receivedPhrase: 'paiement',
      extraHtml: `<p>Merci pour votre paiement. Votre commande est confirmée.</p>`,
    };
  }
  return {
    paymentType: 'Paiement final',
    icon: '✅',
    receivedPhrase: 'paiement final',
    extraHtml: `<p>Votre prestation est terminée. Nous espérons que tout s'est bien passé !</p>
                <p>N'hésitez pas à laisser un avis pour aider d'autres clients.</p>`,
  };
}

const rows = (result) => (Array.isArray(result) ? result : result ? [result] : []);

/** Admins and the request's provider, each address once, never the client's. */
async function copyRecipients(payment, request) {
  const offer = payment.offer_id ? await Offer.findById(payment.offer_id) : null;
  const providerId = offer?.provider_id || request.provider_id;
  const admins = rows(await executeSQL("SELECT email FROM users WHERE role = 'admin'"));
  const provider = providerId
    ? rows(await executeSQL(
        'SELECT u.email FROM providers p INNER JOIN users u ON u.id = p.user_id WHERE p.id = ?',
        [providerId]
      ))
    : [];
  const seen = new Set([String(request.client_email).trim().toLowerCase()]);
  return [...admins, ...provider]
    .map((row) => String(row.email || '').trim())
    .filter((email) => email && !seen.has(email.toLowerCase()) && seen.add(email.toLowerCase()));
}

/** A copy of the invoice. One failed address must not stop the others. */
async function sendInvoiceCopies({ payment, request, paymentType, prefix, attachments }) {
  if (attachments.length === 0) return;
  let recipients = [];
  try {
    recipients = await copyRecipients(payment, request);
  } catch (e) {
    // The client's own e-mail must still leave.
    console.warn('[paymentConfirmationEmail] invoice copy recipients:', e.message);
  }
  for (const to of recipients) {
    try {
      await sendMail({
        to,
        subject: `${prefix}Copie de facture — ${paymentType}, demande #${request.id}`,
        html: `<div style="font-family: Arial, sans-serif; max-width: 600px;">
          <p>Bonjour,</p>
          <p>Un paiement a été enregistré pour la demande #${request.id} : <strong>${payment.amount}€</strong> (${paymentType}).</p>
          <p>Vous trouverez en pièce jointe une copie de la facture envoyée au client.</p>
          <p>L'équipe By Excellence African Services</p>
        </div>`,
        attachments,
      });
    } catch (e) {
      console.warn('[paymentConfirmationEmail] invoice copy failed:', e.message);
    }
  }
}

/**
 * The client gets the confirmation and the invoice; admins and the provider get a copy.
 * @param {number|string} paymentId
 */
async function sendPaymentConfirmationEmail(paymentId) {
  const payment = await Payment.findById(paymentId);
  if (!payment) return { ok: false, error: 'Payment not found' };

  const request = await ServiceRequest.findById(payment.request_id);
  if (!request || !request.client_email) return { ok: false, error: 'Request or client email missing' };

  const { paymentType, icon, receivedPhrase, extraHtml } = paymentEmailCopy(payment);
  const detailUrl = `${FRONTEND_ORIGIN.replace(/\/$/, '')}/ClientRequestDetail?id=${request.id}`;

  let attachments = [];
  let invoiceLine = '';
  try {
    const invoice = await ensurePaymentInvoiceStored(paymentId);
    if (invoice.ok && invoice.buffer) {
      attachments = [
        {
          filename: invoice.filename || `facture-${invoice.invoiceNumber}.pdf`,
          content: invoice.buffer,
          contentType: 'application/pdf',
        },
      ];
      invoiceLine = `<p><strong>Facture :</strong> ${invoice.invoiceNumber} (jointe en PDF). Vous pouvez aussi en télécharger un duplicata depuis votre espace client.</p>`;
    }
  } catch (e) {
    console.warn('[paymentConfirmationEmail] invoice attach failed:', e.message);
  }

  const prefix = isTestPayment(payment) ? '[TEST] ' : '';
  await sendInvoiceCopies({ payment, request, paymentType, prefix, attachments });
  // The client's e-mail choice covers their own message only, not the copies.
  if (!(await emailWantsEmail(request.client_email, 'payments.confirmation'))) {
    return { ok: true, skipped: true, reason: 'prefs' };
  }

  await sendMail({
    to: request.client_email,
    subject: `${prefix}${icon} ${paymentType} confirmé — Facture By Excellence`,
    html: `
                <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
                    <h2 style="color: #0a0a5c;">${paymentType} bien reçu !</h2>
                    <p>Bonjour ${request.client_name || ''},</p>
                    <p>Nous confirmons la réception de votre ${receivedPhrase}.</p>
                    <div style="background: #f8f9fa; padding: 20px; border-radius: 10px; margin: 20px 0;">
                        <h3 style="color: #0a0a5c; margin-top: 0;">Détails du paiement</h3>
                        <p><strong>Prestataire :</strong> ${request.provider_name || ''}</p>
                        <p><strong>Montant :</strong> ${payment.amount}€</p>
                        <p><strong>Type :</strong> ${paymentType}</p>
                        ${
                          request.confirmed_date
                            ? `<p><strong>Date de prestation :</strong> ${new Date(
                                request.confirmed_date
                              ).toLocaleDateString('fr-FR', {
                                weekday: 'long',
                                year: 'numeric',
                                month: 'long',
                                day: 'numeric',
                              })}</p>`
                            : ''
                        }
                        ${invoiceLine}
                    </div>
                    ${extraHtml}
                    <p style="margin-top: 30px;">
                        <a href="${detailUrl}"
                           style="background: #ffe342; color: #0a0a5c; padding: 12px 24px; text-decoration: none; border-radius: 8px; font-weight: bold; display: inline-block;">
                            Voir les détails / télécharger le duplicata
                        </a>
                    </p>
                    <p style="color: #666; font-size: 14px; margin-top: 30px;">
                        L'équipe By Excellence African Services<br>
                        Un service de qualité et de distinction.
                    </p>
                </div>
            `,
    attachments,
  });

  return { ok: true, attachedInvoice: attachments.length > 0 };
}

module.exports = { sendPaymentConfirmationEmail };
