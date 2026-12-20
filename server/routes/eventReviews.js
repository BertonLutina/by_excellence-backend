const router = require('express').Router();
const ctrl = require('../controllers/eventReviewController');
const { authenticate, requireRole } = require('../middleware/auth');
const writeLimit = require('../middleware/reviewWriteRateLimit');

// Lecture publique des avis d'un prestataire.
router.get('/provider/:providerId', ctrl.listForProvider);

// Le prestataire de la mission génère le lien secret qu'il affiche en QR.
router.post('/links', authenticate, writeLimit, requireRole('provider', 'admin'), ctrl.createLink);

// L'invité doit être connecté : il scanne, voit la mission, puis note.
router.get('/links/:token', authenticate, ctrl.getLink);
router.post('/links/:token', authenticate, writeLimit, ctrl.submit);

module.exports = router;
