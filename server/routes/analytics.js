const router = require('express').Router();
const ctrl = require('../controllers/analyticsController');
const { authenticate, requireRole } = require('../middleware/auth');
const { requireSuperAdmin } = require('../middleware/adminPermission');

// Statistiques de fréquentation : réservées aux admins « rois ».
router.get('/admin', authenticate, requireRole('admin'), requireSuperAdmin, ctrl.summary);

module.exports = router;
