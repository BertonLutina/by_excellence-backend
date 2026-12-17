const Offer = require('../models/Offer');
const ServiceRequest = require('../models/ServiceRequest');
const Payment = require('../models/Payment');
const { makeOfferActionToken, tokensMatch } = require('../utils/offerActionToken');
const { FRONTEND_ORIGIN } = require('../../constants/constant');
const { notifyRequestStatusChange, notifyOfferStatusChange } = require('../services/notificationService');

function page(title, bodyHtml) {
  return `<!DOCTYPE html>
<html lang="fr">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${title}</title>
  <style>
    body { font-family: Arial, sans-serif; max-width: 600px; margin: 50px auto; padding: 20px; text-align: center; }
    .success { color: #0a0a5c; }
    .info { color: #0a0a5c; }
    .btn { background: #ffe342; color: #0a0a5c; padding: 12px 24px; text-decoration: none; border-radius: 8px; display: inline-block; margin-top: 20px; font-weight: bold; }
  </style>
</head>
<body>
${bodyHtml}
</body>
</html>`;
}

async function ensureExpectedPaymentForOffer(offer) {
  const paymentType = offer.payment_flow === 'direct_full_payment' ? 'goods_full' : 'deposit';
  const paymentAmount = paymentType === 'goods_full'
    ? Number(offer.total_amount || 0)
    : Number(offer.deposit_amount || 0);
  const existingPayment = await Payment.findAll({
    filters: { request_id: offer.request_id, offer_id: offer.id, type: paymentType },
    limit: 5,
  });
  if (existingPayment.length === 0) {
    await Payment.create({
      request_id: offer.request_id,
      offer_id: offer.id,
      type: paymentType,
      amount: paymentAmount,
      status: 'pending',
    });
  }
  return paymentType;
}

exports.get = async (req, res) => {
  try {
    const offerId = req.query.offer_id;
    const action = req.query.action;
    const token = req.query.token;
    if (!offerId || !action || !token) {
      return res.status(400).send('Missing parameters');
    }

    const offer = await Offer.findById(offerId);
    if (!offer) return res.status(404).send('Offer not found');

    const request = await ServiceRequest.findById(offer.request_id);
    if (!request) return res.status(404).send('Request not found');

    const expected = makeOfferActionToken(offerId, request.client_email);
    if (!tokensMatch(token, expected)) return res.status(403).send('Invalid token');

    const appBase = FRONTEND_ORIGIN.replace(/\/$/, '');
    const detailUrl = `${appBase}/ClientRequestDetail?id=${offer.request_id}`;

    // Links stay in mailboxes: answer only while the offer is still awaiting one.
    const alreadyAccepted = action === 'accept' && offer.status === 'accepted';
    const awaitingAnswer = offer.status === 'sent_to_client';
    if (
      ['accept', 'reject'].includes(action) &&
      (request.status === 'cancelled' || (!awaitingAnswer && !alreadyAccepted))
    ) {
      return res
        .status(409)
        .type('html')
        .send(
          page(
            'Offre indisponible',
            `<h1 class="info">Offre indisponible</h1><p>Cette offre n'attend plus de réponse.</p><a href="${detailUrl}" class="btn">Voir ma demande</a>`
          )
        );
    }

    if (action === 'accept') {
      if (offer.status === 'accepted') {
        await ensureExpectedPaymentForOffer(offer);
        return res
          .status(200)
          .type('html')
          .send(
            page(
              'Offre déjà acceptée',
              `<h1 class="success">Offre déjà acceptée</h1><p>Cette offre avait déjà été acceptée.</p><a href="${detailUrl}" class="btn">Voir ma demande</a>`
            )
          );
      }

      await Offer.update(offerId, { status: 'accepted' });
      await ServiceRequest.update(offer.request_id, { status: 'offer_accepted' });

      notifyOfferStatusChange(offerId, 'accepted').catch(() => {});
      notifyRequestStatusChange(offer.request_id, 'offer_accepted').catch(() => {});

      const paymentType = await ensureExpectedPaymentForOffer(offer);

      const paymentInstructions = paymentType === 'goods_full'
        ? 'Vous allez recevoir les instructions pour le paiement complet.'
        : "Vous allez recevoir les instructions pour le paiement de l'acompte.";

      return res
        .status(200)
        .type('html')
        .send(
          page(
            'Offre acceptée',
            `<h1 class="success">✅ Offre acceptée !</h1>
            <p>Votre acceptation a été enregistrée avec succès.</p>
            <p>${paymentInstructions}</p>
            <a href="${detailUrl}" class="btn">Voir ma demande</a>`
          )
        );
    }

    if (action === 'reject') {
      await Offer.update(offerId, { status: 'rejected' });
      await ServiceRequest.update(offer.request_id, { status: 'in_review' });

      notifyOfferStatusChange(offerId, 'rejected').catch(() => {});
      notifyRequestStatusChange(offer.request_id, 'in_review').catch(() => {});
      return res
        .status(200)
        .type('html')
        .send(
          page(
            'Offre refusée',
            `<h1 class="info">Offre refusée</h1>
            <p>Votre refus a été enregistré. Le prestataire et notre équipe en sont informés.</p>
            <a href="${detailUrl}" class="btn">Voir ma demande</a>`
          )
        );
    }

    return res.status(400).send('Invalid action');
  } catch (err) {
    console.error('[offerRespond]', err);
    return res.status(500).send(`Error: ${err.message}`);
  }
};
