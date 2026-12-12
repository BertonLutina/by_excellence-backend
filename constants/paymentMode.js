/**
 * MODE DE PAIEMENT — à changer avant d'avoir de vrais clients.
 *
 *   0 = TEST        : aucun argent n'est débité. Le bouton « Payer » marque le
 *                     paiement comme payé sur le site, avec la mention TEST.
 *   1 = PRODUCTION  : les paiements passent par Stripe.
 *
 * Après un changement, redéployer le serveur.
 */
const PAYMENT_PRODUCTION = 0;

/** Seul un 0 explicite active le test ; tout le reste reste en production. */
function productionFlag(value) {
  return value === 0 ? 0 : 1;
}

module.exports = { PAYMENT_PRODUCTION: productionFlag(PAYMENT_PRODUCTION), productionFlag };
