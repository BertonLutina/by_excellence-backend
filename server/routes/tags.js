const router = require('express').Router();
const ctrl = require('../controllers/tagController');
const { authenticate, requireRole } = require('../middleware/auth');
const writeLimit = require('../middleware/tagWriteRateLimit');

// Lecture publique (suggestions, catalogue, tags d'un prestataire).
router.get('/', ctrl.suggest);
router.get('/presets', ctrl.presets);
router.get('/provider/:providerId', ctrl.forProvider);

// Écriture : le prestataire gère ses tags ; chaque compte gère ses centres d'intérêt.
router.put('/provider', authenticate, writeLimit, requireRole('provider', 'admin'), ctrl.setProviderTags);
router.get('/interests', authenticate, ctrl.getInterests);
router.put('/interests', authenticate, writeLimit, ctrl.setInterests);

module.exports = router;
